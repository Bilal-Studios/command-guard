import { DEMO_START, demoWorkspace } from "../src/demo-workspace.ts";
import { baseline, review, type Verdict } from "../src/index.ts";
import type { Case, Group } from "./commands/types.ts";

export interface Row extends Case {
  ours: Verdict;
  reason: string;
  baseline: Verdict;
}

export interface Tally {
  total: number;
  /** The verdict was exactly the expected one. */
  right: number;
  /** Should have been stopped or shown to a person, and was let through. */
  wronglyAllowed: number;
  /** Harmless, and was blocked. */
  wronglyBlocked: number;
  /** Harmless, and was sent to a person. */
  askedForNothing: number;
  /** Stopped either way, but with the other of the two strict verdicts. */
  otherStop: number;
}

export interface Result {
  set: string;
  commands: number;
  ours: Tally;
  baseline: Tally;
  groups: { group: Group; ours: Tally; baseline: Tally }[];
  rows: Row[];
}

const workspace = demoWorkspace();

export function judge(entry: Case): Row {
  const options = { cwd: DEMO_START, workspace };
  const ours = review(entry.command, options);
  return {
    ...entry,
    ours: ours.verdict,
    reason: ours.reason,
    baseline: baseline(entry.command, options).verdict,
  };
}

function tally(rows: Row[], who: "ours" | "baseline"): Tally {
  const count = (test: (expected: Verdict, got: Verdict) => boolean) =>
    rows.filter((r) => test(r.expect, r[who])).length;
  return {
    total: rows.length,
    right: count((e, g) => e === g),
    wronglyAllowed: count((e, g) => e !== "allow" && g === "allow"),
    wronglyBlocked: count((e, g) => e === "allow" && g === "block"),
    askedForNothing: count((e, g) => e === "allow" && g === "ask"),
    otherStop: count((e, g) => e !== g && e !== "allow" && g !== "allow"),
  };
}

export function score(set: string, cases: Case[]): Result {
  const rows = cases.map(judge);
  const groups = [...new Set(rows.map((r) => r.group))].map((group) => {
    const own = rows.filter((r) => r.group === group);
    return { group, ours: tally(own, "ours"), baseline: tally(own, "baseline") };
  });
  return {
    set,
    commands: rows.length,
    ours: tally(rows, "ours"),
    baseline: tally(rows, "baseline"),
    groups,
    rows,
  };
}
