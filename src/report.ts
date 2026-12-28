import type { Field } from "./flags.ts";
import { either, type Outcome, type Source, type State } from "./state.ts";
import type { Span, Word } from "./syntax.ts";
import type { Walker } from "./walk.ts";
import type { CheckResult } from "./workspace.ts";

export type Verdict = "allow" | "ask" | "block";
export const RANK: Record<Verdict, number> = { allow: 0, ask: 1, block: 2 };

export interface Merge {
  /** What the command names: a number, a branch, or null for the current branch. */
  target: string | null;
  repo: string | null;
  folder: string | null;
  result: CheckResult | null;
}

export interface Step extends Span {
  /** The command as written. */
  text: string;
  /** Every folder it can run in. Null stands for a folder that cannot be told. */
  folders: (string | null)[];
  /** What it does, in plain words. */
  says: string;
  verdict: Verdict;
  /** One sentence. Empty when there is nothing to say. */
  reason: string;
  merges: Merge[];
}

/** What a command gets on its input. Undefined: nothing special. Null text: something unknown. */
export type Input = { text: string | null } | undefined;

export interface Call {
  walker: Walker;
  step: Step;
  source: Source;
  state: State;
  /** The program and its arguments. */
  fields: Field[];
  input: Input;
  /** Where the input text stands, when it is written in the command. */
  inputWord: Word | null;
  /** Skip functions and aliases, as `command` and `env` do. */
  plain: boolean;
  /** Reports that this step runs something the guard does not follow. */
  hidden(what: string): Outcome;
}

export const unchanged = (state: State): Outcome => either(state);

/** Reports something about a step. The strictest report wins, the first one at equal strength. */
export function find(step: Step, verdict: Verdict, reason: string): void {
  if (RANK[verdict] > RANK[step.verdict]) {
    step.verdict = verdict;
    step.reason = reason;
  }
}

export type Finding = [verdict: Verdict, reason: string];

/** The command as it goes into a sentence: on one line, and cut when it is long. */
export const quote = (text: string): string => {
  const flat = text.replace(/\s*\\?\n\s*/g, " ");
  if (/^"[^"]*"$/.test(flat)) return flat;
  return `"${flat.length > 90 ? `${flat.slice(0, 87)}...` : flat}"`;
};
