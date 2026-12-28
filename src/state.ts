import type { Node, Span } from "./syntax.ts";

/** Text being read, and where each piece of it sits in the command the person sees. */
export interface Source {
  text: string;
  place(span: Span): Span;
}

/** What earlier steps changed outside the shell. It outlives subshells. */
export interface Changes {
  /** Branch per repository root after a checkout. Null means it cannot be told. */
  branches: Record<string, string | null>;
  /** New code went to GitHub, so checks read now are about older code. */
  pushed: string | null;
  /** The link between folder and repository was changed. */
  remotes: string | null;
  /** Something was cloned or created, so a new folder may be a new repository. */
  cloned: boolean;
  /** Something was removed or moved, so a folder that exists now may be gone by then. */
  moved: boolean;
  /** Files this command wrote. */
  written: string[];
  /** Pull requests whose checks an earlier step waited for with success. */
  passed: string[];
}

export interface Shell {
  /** Null when the folder cannot be told. `cwdWhy` then holds the text that caused it. */
  cwd: string | null;
  cwdWhy: string;
  previous: string | null;
  stack: (string | null)[];
  /** Variables set in the command. Null means set to something unknown. */
  vars: Record<string, string | null>;
  exported: string[];
  functions: Record<string, { id: number; body: Node; source: Source }>;
  aliases: Record<string, string>;
  /** $1, $2 … Null when they are not known. */
  args: (string | null)[] | null;
  /** $0, when `bash -c text name` sets it. */
  zero: string | null;
}

/** One way things can stand at some point of the command. */
export interface State {
  shell: Shell;
  changes: Changes;
}

/** Where things can stand after a step, by whether it succeeded. */
export interface Outcome {
  ok: State[];
  fail: State[];
}

export class TooComplex extends Error {}

const MAX_STATES = 32;

export function startState(cwd: string): State {
  return {
    shell: {
      cwd,
      cwdWhy: "",
      previous: null,
      stack: [],
      vars: {},
      exported: [],
      functions: {},
      aliases: {},
      args: null,
      zero: null,
    },
    changes: {
      branches: {},
      pushed: null,
      remotes: null,
      cloned: false,
      moved: false,
      written: [],
      passed: [],
    },
  };
}

export const withShell = (s: State, shell: Partial<Shell>): State => ({
  ...s,
  shell: { ...s.shell, ...shell },
});

export const withChanges = (s: State, changes: Partial<Changes>): State => ({
  ...s,
  changes: { ...s.changes, ...changes },
});

export const setVar = (s: State, name: string, value: string | null, exported = false): State =>
  withShell(s, {
    vars: { ...s.shell.vars, [name]: value },
    exported:
      exported && !s.shell.exported.includes(name) ? [...s.shell.exported, name] : s.shell.exported,
  });

/** The step may end either way and changes nothing. */
export const either = (...states: State[]): Outcome => ({ ok: states, fail: states });

const keyOf = (s: State): string =>
  JSON.stringify(s, (key, value) => (key === "functions" ? idsOf(value) : value));
const idsOf = (functions: Shell["functions"]) =>
  Object.entries(functions).map(([name, f]) => `${name}:${f.id}`);

export function union(...lists: State[][]): State[] {
  const all = lists.flat();
  if (all.length < 2) return all;
  const seen = new Map<string, State>();
  for (const s of all) seen.set(keyOf(s), s);
  if (seen.size > MAX_STATES) throw new TooComplex("it can go too many different ways");
  return [...seen.values()];
}

export const joinOutcomes = (list: Outcome[]): Outcome => ({
  ok: union(...list.map((o) => o.ok)),
  fail: union(...list.map((o) => o.fail)),
});
