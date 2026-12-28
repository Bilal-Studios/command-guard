import { describe } from "./describe.ts";
import { type Field, HOLE } from "./flags.ts";
import { parse, scriptsOf } from "./parse.ts";
import { runCommand } from "./programs.ts";
import type { Input, Step } from "./report.ts";
import {
  either,
  joinOutcomes,
  type Outcome,
  type Shell,
  type Source,
  type State,
  setVar,
  TooComplex,
  union,
  withChanges,
  withShell,
} from "./state.ts";
import type { Node, Part, Script, Span, Word } from "./syntax.ts";
import type { Workspace } from "./workspace.ts";

const MAX_WORK = 4000;
const MAX_CALLS = 25;
const MAX_LOOP = 64;

interface Exits {
  loop: State[][];
  call: State[][];
  shell: State[][];
}

/**
 * Follows every way a command can go and hands each single command to `runCommand`.
 * It keeps a set of possible states instead of one, because `cd x; y` runs y in x or in the old folder.
 */
export class Walker {
  readonly workspace: Workspace;
  readonly steps = new Map<string, Step>();
  private work = 0;
  private depth = 0;
  private functionIds = 0;
  private exits: Exits = { loop: [], call: [], shell: [] };

  constructor(workspace: Workspace) {
    this.workspace = workspace;
  }

  run(text: string, start: State): Outcome {
    return this.script(parse(text), [start], { text, place: (span) => span }, undefined);
  }

  // Control flow ------------------------------------------------------------------------------

  script(script: Script, states: State[], source: Source, input: Input): Outcome {
    let result: Outcome = { ok: states, fail: [] };
    for (const { node, background } of script.items) {
      const before = union(result.ok, result.fail);
      if (background) {
        const after = this.apart(before, (s) => this.node(node, s, source, input));
        result = { ok: union(after.ok, after.fail), fail: [] };
      } else {
        result = this.node(node, before, source, input);
      }
    }
    return result;
  }

  private node(node: Node, states: State[], source: Source, input: Input): Outcome {
    if (states.length === 0) return { ok: [], fail: [] };
    switch (node.type) {
      case "simple":
        return joinOutcomes(states.map((s) => this.simple(node, s, source, input)));
      case "and": {
        const left = this.node(node.left, states, source, input);
        const right = this.node(node.right, left.ok, source, input);
        return { ok: right.ok, fail: union(left.fail, right.fail) };
      }
      case "or": {
        const left = this.node(node.left, states, source, input);
        const right = this.node(node.right, left.fail, source, input);
        return { ok: union(left.ok, right.ok), fail: right.fail };
      }
      case "pipe":
        return this.pipe(node, states, source, input);
      case "group":
        return this.script(node.body, this.redirects(node, states, source), source, input);
      case "subshell":
        return this.apart(this.redirects(node, states, source), (s) =>
          this.script(node.body, s, source, input),
        );
      case "test":
        return either(...this.scripts(node.scripts, states, source));
      case "function": {
        const id = ++this.functionIds;
        const made = states.map((s) =>
          withShell(s, {
            functions: { ...s.shell.functions, [node.name]: { id, body: node.body, source } },
          }),
        );
        return { ok: made, fail: [] };
      }
      case "if": {
        let rest = this.redirects(node, states, source);
        const ends: Outcome[] = [];
        for (const { test, body } of node.branches) {
          const checked = this.script(test, rest, source, input);
          ends.push(this.script(body, checked.ok, source, input));
          rest = checked.fail;
        }
        ends.push(
          node.otherwise
            ? this.script(node.otherwise, rest, source, input)
            : { ok: rest, fail: [] },
        );
        return joinOutcomes(ends);
      }
      case "case": {
        const words = [node.subject, ...node.arms.flatMap((a) => a.patterns)];
        const start = this.words(words, this.redirects(node, states, source), source);
        const ends = node.arms.map((arm) => this.script(arm.body, start, source, input));
        return joinOutcomes([...ends, { ok: start, fail: [] }]);
      }
      case "loop":
        return this.loop(
          this.redirects(node, states, source),
          (s) => {
            const test = this.script(node.test, s, source, input);
            return node.until ? { go: test.fail, stop: test.ok } : { go: test.ok, stop: test.fail };
          },
          (s) => this.script(node.body, s, source, input),
        );
      case "for":
        return this.forLoop(node, states, source, input);
    }
  }

  private loop(
    start: State[],
    test: (states: State[]) => { go: State[]; stop: State[] },
    body: (states: State[]) => Outcome,
  ): Outcome {
    let entry = start;
    for (let round = 0; round < 6; round++) {
      const { go, stop } = test(entry);
      const left: State[] = [];
      this.exits.loop.push(left);
      const after = body(go);
      this.exits.loop.pop();
      const next = union(entry, after.ok, after.fail, left);
      if (next.length === entry.length) return either(...union(stop, left));
      entry = next;
    }
    throw new TooComplex("a loop changes something on every round");
  }

  private forLoop(
    node: Node & { type: "for" },
    states: State[],
    source: Source,
    input: Input,
  ): Outcome {
    const start = this.words(node.words ?? [], this.redirects(node, states, source), source);
    const ends: State[][] = [];
    for (const state of start) {
      const fields = node.words?.flatMap((w) => this.fields(w, state, source));
      const values = fields?.every((f) => f.value !== null) ? fields.map((f) => f.value) : null;
      const once = (s: State[], value: string | null) => {
        const left: State[] = [];
        this.exits.loop.push(left);
        const bound = node.name ? s.map((x) => setVar(x, node.name, value)) : s;
        const after = this.script(node.body, bound, source, input);
        this.exits.loop.pop();
        return union(after.ok, after.fail, left);
      };
      if (values && values.length <= MAX_LOOP) {
        let current = [state];
        const seen: State[] = [];
        for (const value of values) {
          current = once(current, value);
          seen.push(...current);
        }
        // A break can leave the loop after any round.
        ends.push(union(seen.length ? seen : [state]));
      } else {
        const after = this.loop(
          [state],
          (s) => ({ go: s, stop: s }),
          (s) => either(...once(s, null)),
        );
        ends.push(after.ok);
      }
    }
    const all = union(...ends);
    return either(...all);
  }

  private pipe(
    node: Node & { type: "pipe" },
    states: State[],
    source: Source,
    input: Input,
  ): Outcome {
    if (node.items.length === 1) {
      const only = this.node(node.items[0] as Node, states, source, input);
      return node.negated ? { ok: only.fail, fail: only.ok } : only;
    }
    const ends = states.map((state) => {
      let current = [state];
      let feed: Input = input;
      for (const item of node.items) {
        const after = this.apart(current, (s) => this.node(item, s, source, feed));
        const [only] = current;
        feed = { text: only && current.length === 1 ? this.output(item, only, source) : null };
        current = union(after.ok, after.fail);
      }
      // The parts run at the same time, so a finished check in one of them proves nothing.
      return current.map((s) => withChanges(s, { passed: state.changes.passed }));
    });
    return either(...union(...ends));
  }

  /** Runs something in its own shell: folder and variables come back as they were. */
  private apart(states: State[], run: (states: State[]) => Outcome): Outcome {
    return joinOutcomes(
      states.map((state) => {
        const left: State[] = [];
        const saved = this.exits;
        this.exits = { loop: [], call: [], shell: [left] };
        const after = run([state]);
        this.exits = saved;
        const back = (list: State[]) => union(list.map((s) => ({ ...s, shell: state.shell })));
        // `exit` can report success or failure.
        return { ok: back([...after.ok, ...left]), fail: back([...after.fail, ...left]) };
      }),
    );
  }

  /** `exit`, `return`, `break` and `continue`. Null when there is nothing to leave. */
  leave(kind: keyof Exits, state: State): Outcome | null {
    const targets = this.exits[kind];
    if (kind === "shell") {
      targets.at(-1)?.push(state);
      return { ok: [], fail: [] };
    }
    if (targets.length === 0) return null;
    // `break 2` leaves two loops. All of them get the state, which is the careful reading.
    for (const t of targets) t.push(state);
    return { ok: [], fail: [] };
  }

  // Nested text -------------------------------------------------------------------------------

  /** Follows shell text that sits inside another command, such as `bash -c '…'`. */
  nested(
    text: string,
    from: { word: Span | null; source: Source; step: Step },
    states: State[],
    newShell: null | Pick<Shell, "args" | "zero">,
    input?: Input,
  ): Outcome {
    if (++this.depth > MAX_CALLS) throw new TooComplex("commands are nested too deeply");
    const { word, source, step } = from;
    let place = (_: Span): Span => ({ start: step.start, end: step.end });
    if (word) {
      const written = source.text.slice(word.start, word.end);
      const at = written.indexOf(text);
      place =
        at !== -1 && text.length > 0
          ? (s) => source.place({ start: s.start + word.start + at, end: s.end + word.start + at })
          : () => source.place(word);
    }
    try {
      const script = parse(text);
      const inside: Source = { text, place };
      if (!newShell) return this.script(script, states, inside, input);
      return this.apart(states, (list) =>
        this.script(
          script,
          list.map((s) => freshShell(s, newShell)),
          inside,
          input,
        ),
      );
    } finally {
      this.depth--;
    }
  }

  callFunction(name: string, args: Field[], state: State, input: Input): Outcome | null {
    const fn = state.shell.functions[name];
    if (!Object.hasOwn(state.shell.functions, name) || !fn) return null;
    if (++this.depth > MAX_CALLS) throw new TooComplex("a function calls itself");
    const values = args.some((a) => a.several) ? null : args.map((a) => a.value);
    const left: State[] = [];
    this.exits.call.push(left);
    const loops = this.exits.loop;
    this.exits.loop = [];
    try {
      const after = this.node(fn.body, [withShell(state, { args: values })], fn.source, input);
      const back = (list: State[]) =>
        union(list.map((s) => withShell(s, { args: state.shell.args })));
      return { ok: back([...after.ok, ...left]), fail: back([...after.fail, ...left]) };
    } finally {
      this.exits.call.pop();
      this.exits.loop = loops;
      this.depth--;
    }
  }

  // Single commands ---------------------------------------------------------------------------

  private simple(
    node: Node & { type: "simple" },
    state: State,
    source: Source,
    input: Input,
  ): Outcome {
    if (++this.work > MAX_WORK) throw new TooComplex("it has too many steps to follow");
    // $( ) inside the words runs first.
    const inWords = [
      ...node.assigns.flatMap((a) => a.scripts),
      ...node.assigns.flatMap((a) => (a.value ? a.value.parts.flatMap(scriptsOf) : [])),
      ...node.words.flatMap((w) => w.parts.flatMap(scriptsOf)),
    ];
    const ready = this.redirects(node, this.scripts(inWords, [state], source), source);
    return joinOutcomes(ready.map((s) => this.simpleReady(node, s, source, input)));
  }

  private simpleReady(
    node: Node & { type: "simple" },
    state: State,
    source: Source,
    input: Input,
  ): Outcome {
    const assigned = node.assigns.map((a) => {
      const value = a.value ? this.single(a.value, state, source) : null;
      const old = state.shell.vars[a.name];
      const full = a.append ? (value !== null && old != null ? old + value : null) : value;
      return [a.name, full] as const;
    });
    if (node.words.length === 0) {
      let next = state;
      for (const [name, value] of assigned) next = setVar(next, name, value);
      // `x=$(cmd)` fails when cmd fails. A plain `x=1` cannot fail.
      const plain =
        node.redirects.length === 0 &&
        node.assigns.every(
          (a) => a.scripts.length === 0 && (a.value?.parts.flatMap(scriptsOf).length ?? 0) === 0,
        );
      return plain ? { ok: [next], fail: [] } : either(next);
    }

    const fields = node.words.flatMap((w) => this.fields(w, state, source));
    if (fields.length === 0) return either(state);
    let during = state;
    for (const [name, value] of assigned) during = setVar(during, name, value, true);
    const step = this.step(node, source, state);
    const heredoc = node.redirects.findLast((r) => r.heredoc)?.heredoc;
    const hereString = node.redirects.findLast((r) => r.op === "<<<")?.target;
    const fromFile = node.redirects.some((r) => r.op === "<" || r.op === "<>");
    let feed = input;
    let feedWord: Word | null = null;
    if (heredoc) {
      feed = { text: this.single(heredoc, state, source) };
      feedWord = heredoc;
    } else if (hereString) {
      feed = { text: this.single(hereString, state, source) };
      feedWord = hereString;
    } else if (fromFile) {
      feed = { text: null };
    }
    step.says = describe(fields);
    const after = runCommand({
      walker: this,
      step,
      source,
      state: during,
      fields,
      input: feed,
      inputWord: feedWord,
      plain: false,
    });
    if (assigned.length === 0) return after;
    const names = new Set(assigned.map(([name]) => name));
    const restore = (s: State): State => {
      const vars = { ...s.shell.vars };
      for (const name of names) {
        const old = state.shell.vars[name];
        if (old === undefined) delete vars[name];
        else vars[name] = old;
      }
      return withShell(s, { vars, exported: state.shell.exported });
    };
    return { ok: after.ok.map(restore), fail: after.fail.map(restore) };
  }

  private step(node: Span, source: Source, state: State): Step {
    const { start, end } = source.place(node);
    const text = source.text.slice(node.start, node.end);
    const key = `${start}:${end}:${text}`;
    let step = this.steps.get(key);
    if (!step) {
      step = { start, end, text, folders: [], says: "", verdict: "allow", reason: "", merges: [] };
      this.steps.set(key, step);
    }
    if (!step.folders.includes(state.shell.cwd)) step.folders.push(state.shell.cwd);
    return step;
  }

  /** Follows scripts that run on the side, such as `$(…)`. Only their outside changes last. */
  private scripts(scripts: Script[], states: State[], source: Source): State[] {
    let current = states;
    for (const script of scripts) {
      const after = this.apart(current, (s) => this.script(script, s, source, undefined));
      current = union(after.ok, after.fail);
    }
    return current;
  }

  private words(words: Word[], states: State[], source: Source): State[] {
    return this.scripts(
      words.flatMap((w) => w.parts.flatMap(scriptsOf)),
      states,
      source,
    );
  }

  private redirects(
    node: { redirects: { op: string; target: Word | null; heredoc: Word | null }[] },
    states: State[],
    source: Source,
  ): State[] {
    const words = node.redirects.flatMap((r) => [r.target, r.heredoc].filter((w) => w !== null));
    const after = this.words(words, states, source);
    const files = node.redirects.filter((r) => r.op.includes(">") && r.op !== ">&" && r.target);
    if (files.length === 0) return after;
    return after.map((s) => {
      const names = files.map((r) => this.single(r.target as Word, s, source));
      return withChanges(s, {
        written: [...s.changes.written, ...names.filter((n) => n !== null)],
      });
    });
  }

  // Values ------------------------------------------------------------------------------------

  /** The text of a word that never splits, such as the right side of `NAME=`. */
  single(word: Word, state: State, source: Source): string | null {
    let out = "";
    for (const [i, part] of word.parts.entries()) {
      if (part.kind === "glob") {
        out += part.text;
        continue;
      }
      if (i === 0 && part.kind === "text" && !part.quoted && part.text.startsWith("~")) {
        const home = this.tilde(part.text);
        if (home === null) return null;
        out += home;
        continue;
      }
      const value = part.kind === "text" ? part.text : this.value(part, state, source);
      if (value === null) return null;
      out += value;
    }
    return out;
  }

  private tilde(text: string): string | null {
    const home = this.workspace.home;
    return home !== null && (text === "~" || text.startsWith("~/")) ? home + text.slice(1) : null;
  }

  private value(part: Part, state: State, source: Source): string | null {
    const { shell } = state;
    if (part.kind === "script") {
      const [only] = part.script.items;
      if (part.script.items.length !== 1 || !only) return null;
      return this.output(only.node, state, source)?.replace(/\n+$/, "") ?? null;
    }
    if (part.kind !== "var") return null;
    if (/^[1-9]$/.test(part.name)) return shell.args?.[Number(part.name) - 1] ?? null;
    if (part.name === "0") return shell.zero;
    if (part.name === "PWD") return shell.cwd;
    if (part.name === "HOME" && !Object.hasOwn(shell.vars, "HOME")) return this.workspace.home;
    return Object.hasOwn(shell.vars, part.name) ? (shell.vars[part.name] ?? null) : null;
  }

  /** Works out a word. Unquoted values split at spaces, so one word can become several. */
  fields(word: Word, state: State, source: Source): Field[] {
    const raw = source.text.slice(word.start, word.end);
    const at = { start: word.start, end: word.end };
    const { parts } = word;
    const [first] = parts;
    if (parts.length === 1 && first?.kind === "glob" && first.text === "[") {
      return [{ value: "[", shape: "[", several: false, raw, at }];
    }
    if (parts.length === 1 && first?.kind === "var" && first.quoted && first.name === "@") {
      const { args } = state.shell;
      if (args) {
        return args.map((v) => ({ value: v, shape: v ?? HOLE, several: false, raw, at }));
      }
      return [{ value: null, shape: HOLE, several: true, raw, at }];
    }
    const out: Field[] = [];
    let current: Field | null = null;
    const add = (value: string | null, shape: string, several = false) => {
      current ??= { value: "", shape: "", several: false, raw, at };
      current.value = current.value === null || value === null ? null : current.value + value;
      current.shape += shape;
      current.several ||= several;
    };
    const close = () => {
      if (current) out.push(current);
      current = null;
    };
    for (const [i, part] of parts.entries()) {
      if (part.kind === "text") {
        const home = i === 0 && !part.quoted && part.text.startsWith("~");
        const text = home ? this.tilde(part.text) : part.text;
        add(text, text ?? HOLE);
      } else if (part.kind === "glob") {
        add(null, part.text, true);
      } else {
        const value = this.value(part, state, source);
        if (part.quoted) {
          add(value, value ?? HOLE, part.kind === "var" && part.name === "@");
        } else if (
          value === null ||
          /[*?[\\]/.test(value) ||
          Object.hasOwn(state.shell.vars, "IFS")
        ) {
          add(null, HOLE, part.kind !== "arith");
        } else {
          for (const [j, piece] of value.split(/[ \t\n]+/).entries()) {
            if (j > 0) close();
            if (piece) add(piece, piece);
          }
        }
      }
    }
    close();
    return out;
  }

  /** What a command prints, when that is plain from reading it: echo, printf and cat with a heredoc. */
  private output(node: Node, state: State, source: Source): string | null {
    if (node.type !== "simple" || node.assigns.length > 0) return null;
    const fields = node.words.flatMap((w) => this.fields(w, state, source));
    const [name, ...rest] = fields.map((f) => f.value);
    if (!name || rest.includes(null)) return null;
    if (Object.hasOwn(state.shell.functions, name) || Object.hasOwn(state.shell.aliases, name)) {
      return null;
    }
    const args = rest as string[];
    const heredoc = node.redirects.find((r) => r.heredoc)?.heredoc;
    if (name === "cat" && args.length === 0 && heredoc && node.redirects.length === 1) {
      return this.single(heredoc, state, source);
    }
    if (node.redirects.length > 0 || args.some((a) => a.includes("\\") && name === "echo")) {
      return null;
    }
    if (name === "echo") {
      if (args[0] === "-n") return args.slice(1).join(" ");
      return args[0]?.startsWith("-") ? null : `${args.join(" ")}\n`;
    }
    if (name === "printf" && args[0] !== undefined && !args[0].startsWith("-")) {
      const format = args[0].replaceAll("\\n", "\n");
      if (format.includes("\\")) return null;
      if (!format.includes("%")) return format;
      if (/^%s\n?$/.test(format) && args.length > 1) {
        return args
          .slice(1)
          .map((a) => format.replace("%s", () => a))
          .join("");
      }
    }
    return null;
  }
}

/** A new shell process keeps the folder and the exported variables only. */
function freshShell(state: State, given: Pick<Shell, "args" | "zero">): State {
  const { shell } = state;
  const vars: Shell["vars"] = {};
  for (const name of shell.exported) vars[name] = shell.vars[name] ?? null;
  return withShell(state, {
    vars,
    ...given,
    functions: {},
    aliases: {},
    stack: [],
    previous: null,
  });
}
