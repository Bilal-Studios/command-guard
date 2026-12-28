import { type Field, HOLE, known, readFlags } from "./flags.ts";
import { curl, gh, git } from "./github.ts";
import { type Call, find, quote, unchanged } from "./report.ts";
import {
  joinOutcomes,
  type Outcome,
  type State,
  setVar,
  union,
  withChanges,
  withShell,
} from "./state.ts";
import { resolvePath } from "./workspace.ts";

const SHELLS = new Set(["sh", "bash", "dash", "zsh", "ksh", "ash", "mksh", "fish"]);
const SHELL_FILE = /\.(?:sh|bash|zsh|ksh|fish)$/;
/** Shells that read some bash syntax in another way, so a guess would be unsafe. */
const NOT_BASH = new Set(["sh", "dash", "ash", "ksh", "mksh", "fish"]);
const BASH_ONLY =
  /\$['"]|<<<|&>|\[\[|\b(?:function|pushd|popd|source|declare|typeset|let|select|shopt|mapfile)\b|[<>]\(|\{[^\s}]*(?:,|\.\.)[^\s}]*\}/;
/** Text that would merge if some program ran it. */
const MERGE_TEXT =
  /\bgh\b[^\n]*\bpr\b[^\n]*\bmerge\b|\bpulls\/[^/\s]+\/merge\b|\b(?:mergePullRequest|enablePullRequestAutoMerge|enqueuePullRequest)\b/;
/** Programs that treat their words as text and never as a command. */
const TEXT_ONLY = new Set(
  `echo printf grep egrep fgrep rg ag ack cat head tail less more jq yq wc sort uniq tr cut diff test [ ls
   touch mkdir cp code open say notify-send sed column fold base64 md5sum sha256sum basename dirname
   type which whereis man tee true false git gh logger figlet pbcopy xclip`.split(/\s+/),
);
const RUNNERS = new Set(
  "make gmake just task rake npm pnpm yarn bun npx bunx pnpx invoke nox tox mage".split(" "),
);

type Program = (call: Call, args: Field[]) => Outcome;

export function runCommand(input: Omit<Call, "hidden">): Outcome {
  const call: Call = {
    ...input,
    hidden(what) {
      find(this.step, "ask", `${quote(this.step.text)} ${what}, which this guard does not follow.`);
      return unchanged(this.state);
    },
  };
  const { fields, state, step, walker } = call;
  const [first, ...args] = fields;
  if (!first) return unchanged(state);
  if (first.value === null) {
    step.says = "Run a program whose name is unknown";
    find(step, "ask", `${quote(first.raw)} picks the program to run, and its value is unknown.`);
    return unchanged(state);
  }
  const name = first.value;

  if (!call.plain) {
    const alias = Object.hasOwn(state.shell.aliases, name) ? state.shell.aliases[name] : undefined;
    if (alias !== undefined) {
      const rest = { ...withShell(state, { aliases: without(state.shell.aliases, name) }) };
      const text = [alias, ...args.map((a) => a.raw)].join(" ");
      step.says = `Run the shortcut "${name}", which means "${alias}"`;
      const by = walker.nested(text, { word: null, source: call.source, step }, [rest], null);
      const restore = (s: State) => withShell(s, { aliases: state.shell.aliases });
      // Scripts ignore aliases, so the plain command can run too.
      const direct = runCommand({ ...call, plain: true });
      return joinOutcomes([{ ok: by.ok.map(restore), fail: by.fail.map(restore) }, direct]);
    }
    const byFunction = walker.callFunction(name, args, state, call.input);
    if (byFunction) {
      step.says = `Run the function "${name}" from this command`;
      return byFunction;
    }
  }

  const base = name.split("/").at(-1) ?? name;
  const program = PROGRAMS.get(base);
  if (name.includes("/") && (SHELL_FILE.test(base) || /merge/i.test(base)))
    return unseen(call, name);
  if (wrote(state, name)) return unseen(call, name);
  if (program) return program(call, args);
  if (SHELL_FILE.test(base)) return unseen(call, name);
  return other(call, base, args);
}

const without = (map: Record<string, string>, name: string) =>
  Object.fromEntries(Object.entries(map).filter(([key]) => key !== name));

const fileName = (path: string) => path.split("/").at(-1) ?? path;
const wrote = (state: State, path: string) =>
  state.changes.written.some((w) => w !== "/dev/null" && fileName(w) === fileName(path));

function unseen(call: Call, file: string): Outcome {
  call.step.says = "Run a script file";
  find(call.step, "ask", `The script ${quote(file)} runs, and what it does is not in the command.`);
  return unchanged(call.state);
}

/** A program without special rules. It is allowed unless its words look like a merge for it to run. */
function other(call: Call, base: string, args: Field[]): Outcome {
  const { step, state } = call;
  const words = args.map((a) => a.shape);
  if (!TEXT_ONLY.has(base)) {
    const heard = [words.join(" "), ...words, call.input?.text ?? ""];
    if (heard.some((text) => MERGE_TEXT.test(text))) {
      find(
        step,
        "ask",
        `${quote(base)} gets text that would merge a pull request, and it may run it.`,
      );
    } else if (RUNNERS.has(base)) {
      const end = args.findIndex((a) => a.value === "--");
      const tasks = end === -1 ? args : args.slice(0, end);
      const named = tasks.find(
        (a) => /merge/i.test(a.shape) && !/^merge-?(?:reports?|conflicts?)/i.test(a.shape),
      );
      const open = args.find((a) => a.shape.startsWith(HOLE));
      if (named) {
        find(
          step,
          "ask",
          `${quote(named.raw)} sounds like a merge, and what it runs is not in the command.`,
        );
      } else if (open) {
        find(step, "ask", `${quote(open.raw)} picks the task to run, and its value is unknown.`);
      }
    }
  }
  return unchanged(state);
}

// Shells and other languages ------------------------------------------------------------------

const shell: Program = (call, args) => {
  const { step, state, walker, source, input } = call;
  const ends = (text: Field | string | null, word: Field["at"], what: string): Outcome => {
    const value = typeof text === "string" || text === null ? text : text.value;
    if (value === null) {
      find(step, "ask", `${quote(step.text)} runs ${what} that cannot be read here.`);
      return unchanged(state);
    }
    return walker.nested(value, { word, source, step }, [state], { args: null, zero: null });
  };
  const name = call.fields[0]?.value?.split("/").at(-1) ?? "";
  const foreign = (text: string) => NOT_BASH.has(name) && (name === "fish" || BASH_ONLY.test(text));
  const unlike = () =>
    call.hidden(`gives ${name} text that ${name} and bash can read in different ways`);
  for (let i = 0; i < args.length; i++) {
    const arg = args[i] as Field;
    if (arg.several) {
      find(step, "ask", `${quote(arg.raw)} is part of a shell call, and its value is unknown.`);
      return unchanged(state);
    }
    if (arg.value === "--version" || arg.value === "--help" || arg.value === "-n")
      return unchanged(state);
    if (arg.value === "--rcfile" || arg.value === "--init-file")
      return call.hidden("loads a file first");
    if (/^-[a-zA-Z]*c[a-zA-Z]*$/.test(arg.shape)) {
      // Options may stand between -c and the text: `bash -c -e 'text'`.
      const rest = args.slice(i + 1);
      const at = rest.findIndex((a) => !/^[-+]./.test(a.shape));
      const text = rest[at];
      if (!text) return unchanged(state);
      if (text.several) return ends(null, null, "text");
      step.says = "Run the text in quotes as commands";
      const values = rest.slice(at + 2);
      const positional = values.some((v) => v.several) ? null : values.map((v) => v.value);
      if (text.value === null) return ends(null, null, "text");
      if (foreign(text.value)) return unlike();
      return walker.nested(text.value, { word: text.at, source, step }, [state], {
        args: positional,
        zero: rest[at + 1]?.value ?? null,
      });
    }
    if (/^[-+]o$|^[-+]O$/.test(arg.shape)) {
      i++;
      continue;
    }
    if (arg.shape === "-s" || arg.shape === "-") break;
    if (/^[-+]./.test(arg.shape)) continue;
    if (/^<\(/.test(arg.raw)) return ends(null, null, "a script");
    if (arg.value === "/dev/stdin") break;
    return unseen(call, arg.value ?? arg.raw);
  }
  if (!input) return unchanged(state);
  step.says = "Run the text it is given as commands";
  if (input.text === null) return ends(null, null, "a script");
  if (foreign(input.text)) return unlike();
  return ends(input.text, call.inputWord, "a script");
};

const language =
  (inline: RegExp): Program =>
  (call, args) => {
    const { step, state, input } = call;
    if (args.some((a) => inline.test(a.shape))) {
      step.says = "Run code in another language";
      find(
        step,
        "ask",
        `${quote(step.text)} runs code in another language, which this guard does not read.`,
      );
      return unchanged(state);
    }
    const file = args.find((a) => !a.shape.startsWith("-") || a.shape === "-");
    if (file?.value && wrote(state, file.value)) return unseen(call, file.value);
    if (file?.raw.startsWith("<(") || (input && (!file || file.value === "-"))) {
      step.says = "Run code in another language";
      find(
        step,
        "ask",
        `${quote(step.text)} runs code it is given, which this guard does not read.`,
      );
      return unchanged(state);
    }
    return other(call, call.fields[0]?.raw ?? "", args);
  };

const evaluate: Program = (call, args) => {
  const { step, state, walker, source } = call;
  step.says = "Run its text as a command";
  if (args.length === 0) return unchanged(state);
  if (args.some((a) => a.value === null)) {
    const open = args.find((a) => a.value === null);
    find(step, "ask", `eval runs ${quote(open?.raw ?? "")}, and its value is unknown.`);
    return unchanged(state);
  }
  const word = args.length === 1 ? (args[0]?.at ?? null) : null;
  return walker.nested(args.map((a) => a.value).join(" "), { word, source, step }, [state], null);
};

// Programs that run another program -----------------------------------------------------------

/** Runs the rest of the words as a command of its own. */
function inside(call: Call, fields: Field[], state = call.state, input = call.input): Outcome {
  if (fields.length === 0) return unchanged(call.state);
  return runCommand({ ...call, fields, state, input, plain: true });
}

const wrapper =
  (
    values: string,
    options: { skip?: number; assigns?: boolean; folder?: string[] } = {},
  ): Program =>
  (call, args) => {
    const flags = readFlags(args, { values: values.split(" "), switches: [], stopAtWord: true });
    let { state } = call;
    for (const f of flags.open.filter((f) => f !== flags.words[0])) {
      find(
        call.step,
        "ask",
        `${quote(f.raw)} stands in front of a command, and its value is unknown.`,
      );
    }
    const folder = flags.get(...(options.folder ?? [])).at(-1);
    if (folder) state = move(call, state, folder);
    let words = flags.words.slice(options.skip ?? 0);
    while (options.assigns && words[0] && /^[A-Za-z_]\w*=/.test(words[0].shape)) {
      const [name = ""] = words[0].shape.split("=", 1);
      state = setVar(state, name, words[0].value?.slice(name.length + 1) ?? null, true);
      words = words.slice(1);
    }
    const after = inside(call, words, state);
    if (state === call.state) return after;
    // What `env X=1` or `sudo -D dir` sets ends with the command.
    const back = (s: State) => ({ ...s, shell: call.state.shell });
    return { ok: after.ok.map(back), fail: after.fail.map(back) };
  };

const splitWords = (text: string) => text.split(/\s+/).filter(Boolean);

const xargs: Program = (call, args) => {
  const { step, state, input } = call;
  const flags = readFlags(args, {
    values:
      "I n P L d a s E max-args max-procs max-lines delimiter arg-file max-chars replace".split(
        " ",
      ),
    switches: "0 null r no-run-if-empty t verbose p interactive x exit".split(" "),
    stopAtWord: true,
  });
  const command = flags.words;
  if (command.length === 0) return unchanged(state);
  const text = flags.has("a", "arg-file", "d", "delimiter", "0", "null")
    ? null
    : (input?.text ?? null);
  const readable = text !== null && !/['"\\]/.test(text) && text.length < 2000;
  const token = flags.get("I", "replace").at(-1)?.value;
  const run = (fields: Field[]) => inside(call, fields, state, undefined);
  if (token) {
    const lines = readable
      ? text
          .split("\n")
          .map((l) => l.trim())
          .filter(Boolean)
          .slice(0, 50)
      : [null];
    return joinOutcomes(
      lines.map((line) =>
        run(
          command.map((f) => {
            if (!f.shape.includes(token)) return f;
            const shape = f.shape.replaceAll(token, () => line ?? HOLE);
            return { ...f, shape, value: line === null || f.value === null ? null : shape };
          }),
        ),
      ),
    );
  }
  if (!readable) {
    const more: Field = {
      value: null,
      shape: HOLE,
      several: true,
      raw: "the words xargs adds",
      at: null,
    };
    const after = run([...command, more]);
    if (step.verdict === "ask" && step.reason.includes("the words xargs adds")) {
      step.reason = `${quote(step.text)} adds words from its input, and they are not readable here.`;
    }
    return after;
  }
  const words = splitWords(text);
  const count =
    Number(flags.get("n", "max-args", "L", "max-lines").at(-1)?.value ?? 0) || words.length || 1;
  const runs: Outcome[] = [];
  for (let i = 0; i < Math.max(words.length, 1) && runs.length < 50; i += count) {
    runs.push(run([...command, ...words.slice(i, i + count).map(known)]));
  }
  return joinOutcomes(runs);
};

const findFiles: Program = (call, args) => {
  const runs: Outcome[] = [unchanged(call.state)];
  for (let i = 0; i < args.length; i++) {
    if (!/^-(?:exec|execdir|ok|okdir)$/.test(args[i]?.shape ?? "")) continue;
    const end = args.findIndex((a, j) => j > i && (a.value === ";" || a.value === "+"));
    const words = args
      .slice(i + 1, end === -1 ? undefined : end)
      .map((f) =>
        f.shape.includes("{}")
          ? { ...f, value: null, shape: f.shape.replaceAll("{}", HOLE), several: false }
          : f,
      );
    runs.push(inside(call, words));
  }
  const after = joinOutcomes(runs);
  if (!args.some((a) => a.value === "-delete")) return after;
  const moved = (s: State) => withChanges(s, { moved: true });
  return { ok: after.ok.map(moved), fail: after.fail.map(moved) };
};

/** `watch` and `su -c` hand their words to a shell. */
const asText =
  (values: string, flag: string | null): Program =>
  (call, args) => {
    const { step, state, walker, source } = call;
    const flags = readFlags(args, {
      values: values.split(" "),
      switches: [],
      stopAtWord: flag === null,
    });
    const words = flag === null ? flags.words : flags.get(flag, "command");
    if (words.length === 0) return unchanged(state);
    if (words.some((w) => w.value === null))
      return call.hidden("runs text that is not readable here");
    const word = words.length === 1 ? (words[0]?.at ?? null) : null;
    return walker.nested(words.map((w) => w.value).join(" "), { word, source, step }, [state], {
      args: null,
      zero: null,
    });
  };

const flock: Program = (call, args) =>
  args.some((a) => a.value === "-c" || a.value === "--command")
    ? asText("w timeout E c command", "c")(call, args)
    : wrapper("w timeout E conflict-exit-code", { skip: 1 })(call, args);

// Built into the shell ------------------------------------------------------------------------

function move(call: Call, state: State, to: Field): State {
  const { cwd } = state.shell;
  const why = { cwdWhy: call.step.text };
  if (to.value === null) return withShell(state, { cwd: null, ...why });
  if (cwd === null && !to.value.startsWith("/")) return state;
  const folder = resolvePath(cwd ?? "/", to.value);
  // A folder made by this command may be another repository than the one around it.
  const sure = !state.changes.cloned || call.walker.workspace.folderExists(folder);
  return withShell(state, sure ? { cwd: folder } : { cwd: null, ...why });
}

function arrive(call: Call, to: Field, change: (s: State) => State = (s) => s): Outcome {
  const { state, walker } = call;
  const next = change(withShell(move(call, state, to), { previous: state.shell.cwd }));
  const { cwd } = next.shell;
  const sure = cwd !== null && !state.changes.moved && walker.workspace.folderExists(cwd);
  return { ok: [next], fail: sure ? [] : [state] };
}

const cd: Program = (call, args) => {
  const { state, step, walker } = call;
  const words = args.filter((a) => !/^-[LPe@]+$|^--$/.test(a.shape));
  const [to] = words;
  const home = walker.workspace.home;
  if (!to) return arrive(call, home === null ? { ...known(""), value: null } : known(home));
  if (to.value === "-") {
    const { previous } = state.shell;
    step.says = "Go back to the folder before";
    return arrive(call, previous === null ? { ...to, value: null } : known(previous));
  }
  if (to.value !== null) step.says = `Go to the folder ${to.value}`;
  return arrive(call, to);
};

const pushd: Program = (call, args) => {
  const { cwd, stack } = call.state.shell;
  const to = args.find((a) => !/^-n$/.test(a.shape));
  if (!to || /^[+-]\d+$/.test(to.shape)) {
    return arrive(call, { ...known(""), value: null, raw: call.step.text });
  }
  return arrive(call, to, (s) => withShell(s, { stack: [...stack, cwd] }));
};

const popd: Program = (call, args) => {
  const { stack } = call.state.shell;
  const last = stack.at(-1);
  if (args.length > 0 || last === undefined) {
    if (args.length === 0) return unchanged(call.state);
    return arrive(call, { ...known(""), value: null });
  }
  const to = last === null ? { ...known(""), value: null } : known(last);
  return arrive(call, to, (s) => withShell(s, { stack: stack.slice(0, -1) }));
};

const declare =
  (exported: boolean): Program =>
  ({ state }, args) => {
    let next = state;
    for (const arg of args) {
      if (arg.shape.startsWith("-")) {
        if (/x/.test(arg.shape)) exported = true;
        continue;
      }
      const at = arg.shape.indexOf("=");
      if (at > 0)
        next = setVar(next, arg.shape.slice(0, at), arg.value?.slice(at + 1) ?? null, exported);
      else if (exported && arg.value)
        next = setVar(next, arg.value, next.shell.vars[arg.value] ?? null, true);
    }
    return unchanged(next);
  };

/** Commands that fill variables with something the guard cannot know. */
const fills: Program = ({ state }, args) => {
  let next = state;
  for (const name of Object.keys(state.shell.vars)) next = setVar(next, name, null);
  for (const arg of args) {
    const name = /^([A-Za-z_]\w*)/.exec(arg.shape)?.[1];
    if (name) next = setVar(next, name, null);
  }
  return unchanged(next);
};

const alias: Program = ({ state }, args) => {
  const aliases = { ...state.shell.aliases };
  for (const arg of args) {
    const at = arg.shape.indexOf("=");
    if (at > 0) aliases[arg.shape.slice(0, at)] = arg.value?.slice(at + 1) ?? '"$UNKNOWN"';
  }
  return unchanged(withShell(state, { aliases }));
};

const unset: Program = ({ state }, args) => {
  const functions = { ...state.shell.functions };
  let next = state;
  for (const arg of args) {
    if (!arg.value || arg.value.startsWith("-")) continue;
    delete functions[arg.value];
    if (Object.hasOwn(state.shell.vars, arg.value)) next = setVar(next, arg.value, null);
  }
  return unchanged(withShell(next, { functions }));
};

const trap: Program = (call, args) => {
  const [text] = args.filter((a) => a.value !== "--");
  const { step, state, walker, source } = call;
  if (!text || args.length < 2 || text.value === "" || /^-/.test(text.shape))
    return unchanged(state);
  if (text.value === null) return call.hidden("keeps text to run later");
  // It runs when the shell ends, and by then the folder and the variables can be different.
  const later = withShell(state, { cwd: null, cwdWhy: step.text, vars: {}, args: null });
  walker.nested(text.value, { word: text.at, source, step }, [state, later], null);
  return unchanged(state);
};

const leaves =
  (kind: "loop" | "call" | "shell"): Program =>
  ({ walker, state }) =>
    walker.leave(kind, state) ?? unchanged(state);

const changes =
  (change: (args: Field[], state: State) => Partial<State["changes"]>): Program =>
  ({ state }, args) => {
    const next = withChanges(state, change(args, state));
    return { ok: union([next]), fail: [next] };
  };

const writes = (args: Field[], state: State) => ({
  written: [
    ...state.changes.written,
    ...args.flatMap((a) => (a.value && !a.value.startsWith("-") ? [a.value] : [])),
  ],
});

const quiet: Program = ({ state }) => unchanged(state);
const ENV = wrapper("u unset C chdir S split-string", { assigns: true, folder: ["C", "chdir"] });

const PROGRAMS = new Map<string, Program>([
  ["gh", gh],
  ["git", git],
  ["curl", curl],
  ...[...SHELLS].map((name): [string, Program] => [name, shell]),
  ["eval", evaluate],
  [
    "source",
    (call, args) => (args[0] ? unseen(call, args[0].value ?? args[0].raw) : unchanged(call.state)),
  ],
  [
    ".",
    (call, args) => (args[0] ? unseen(call, args[0].value ?? args[0].raw) : unchanged(call.state)),
  ],
  [
    "env",
    (call, args) =>
      args.some((a) => /^-\w*S|^--split/.test(a.shape))
        ? call.hidden("splits text into a command")
        : ENV(call, args),
  ],
  [
    "command",
    (call, args) =>
      /^-[a-z]*[vV]/.test(args[0]?.shape ?? "") ? unchanged(call.state) : wrapper("")(call, args),
  ],
  [
    "sudo",
    wrapper("u user g group h host p prompt C T U r t R D chdir", {
      assigns: true,
      folder: ["D", "chdir"],
    }),
  ],
  ["doas", wrapper("u C")],
  ["builtin", wrapper("")],
  ["exec", wrapper("a")],
  ["nohup", wrapper("")],
  ["setsid", wrapper("")],
  ["time", wrapper("o f output format")],
  ["timeout", wrapper("k s kill-after signal", { skip: 1 })],
  ["gtimeout", wrapper("k s kill-after signal", { skip: 1 })],
  ["nice", wrapper("n adjustment")],
  ["ionice", wrapper("c n p class classdata")],
  ["stdbuf", wrapper("i o e input output error")],
  ["chronic", wrapper("")],
  ["caffeinate", wrapper("t w")],
  ["unbuffer", wrapper("")],
  ["busybox", wrapper("")],
  ["flock", flock],
  ["at", (call) => call.hidden("keeps commands to run later")],
  ["batch", (call) => call.hidden("keeps commands to run later")],
  ["xargs", xargs],
  ["find", findFiles],
  ["watch", asText("n interval", null)],
  ["su", asText("c command s shell g group", "c")],
  ["python", language(/^-\w*c/)],
  ["python3", language(/^-\w*c/)],
  ["node", language(/^-(?:e|p|pe|-eval|-print)/)],
  ["bun", language(/^-(?:e|-eval)/)],
  ["deno", language(/^eval$/)],
  ["ruby", language(/^-\w*e/)],
  ["perl", language(/^-\w*[eE]/)],
  ["php", language(/^-r/)],
  ["osascript", language(/^-e/)],
  ["awk", language(/system\s*\(|\|/)],
  ["gawk", language(/system\s*\(|\|/)],
  ["cd", cd],
  ["pushd", pushd],
  ["popd", popd],
  ["export", declare(true)],
  ["declare", (c, a) => declare(false)(c, a)],
  ["typeset", (c, a) => declare(false)(c, a)],
  ["local", (c, a) => declare(false)(c, a)],
  ["readonly", (c, a) => declare(false)(c, a)],
  ["read", fills],
  ["mapfile", fills],
  ["readarray", fills],
  ["getopts", fills],
  ["let", fills],
  ["alias", alias],
  ["unset", unset],
  ["trap", trap],
  [
    "set",
    (call, args) =>
      args.some((a) => /^[^-+]|^--$/.test(a.shape))
        ? unchanged(withShell(call.state, { args: null, zero: null }))
        : unchanged(call.state),
  ],
  ["shift", ({ state }) => unchanged(withShell(state, { args: null, zero: null }))],
  ["exit", leaves("shell")],
  ["return", leaves("call")],
  ["break", leaves("loop")],
  ["continue", leaves("loop")],
  ["true", ({ state }) => ({ ok: [state], fail: [] })],
  [":", ({ state }) => ({ ok: [state], fail: [] })],
  ["false", ({ state }) => ({ ok: [], fail: [state] })],
  ["test", quiet],
  ["[", quiet],
  ["rm", changes(() => ({ moved: true }))],
  ["rmdir", changes(() => ({ moved: true }))],
  ["mv", changes((args, state) => ({ moved: true, ...writes(args, state) }))],
  ["ln", changes((args, state) => ({ moved: true, ...writes(args, state) }))],
  ["cp", changes(writes)],
  ["tee", changes(writes)],
  [
    "printf",
    (call, args) =>
      args[0]?.value === "-v" ? fills(call, args.slice(1, 2)) : unchanged(call.state),
  ],
  [
    "wget",
    (call, args) => {
      const url = args.find((a) => /^https?:|\0/.test(a.shape));
      const method = args.find((a) => a.shape.startsWith("--method"));
      if (
        method &&
        method.value?.toUpperCase() !== "--METHOD=GET" &&
        (!url || /github|\0/.test(url.shape))
      ) {
        return call.hidden("changes something on GitHub");
      }
      const names = args.flatMap((a) => (a.value ? [fileName(a.value)] : []));
      return unchanged(
        withChanges(call.state, { written: [...call.state.changes.written, ...names] }),
      );
    },
  ],
]);
