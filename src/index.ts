import { type Merge, RANK, type Step, type Verdict } from "./report.ts";
import { startState, TooComplex } from "./state.ts";
import { ParseError } from "./syntax.ts";
import { Walker } from "./walk.ts";
import type { Workspace } from "./workspace.ts";

export { baseline } from "./baseline.ts";
export type { Merge, Step, Verdict } from "./report.ts";
export * from "./workspace.ts";

export interface Report {
  verdict: Verdict;
  /** One sentence on why, naming the part of the command. */
  reason: string;
  /** The single commands, in the order they stand in the text. */
  steps: Step[];
  merges: Merge[];
}

/**
 * Reads a shell command and says whether an agent may run it. The command is never run.
 * What cannot be read with certainty ends in "ask", never in "allow".
 */
export function review(command: string, options: { cwd: string; workspace: Workspace }): Report {
  const walker = new Walker(options.workspace);
  let problem = "";
  try {
    walker.run(command, startState(options.cwd));
  } catch (error) {
    if (error instanceof ParseError)
      problem = `This cannot be read with certainty: ${error.message}.`;
    else if (error instanceof TooComplex)
      problem = `This is too complex to follow: ${error.message}.`;
    else if (error instanceof RangeError) problem = "This is nested too deeply to follow.";
    else throw error;
  }
  const steps = [...walker.steps.values()].sort((a, b) => a.start - b.start || b.end - a.end);
  const merges = steps.flatMap((s) => s.merges);
  let worst: Step | undefined;
  for (const step of steps) {
    if (step.verdict !== "allow" && (!worst || RANK[step.verdict] > RANK[worst.verdict]))
      worst = step;
  }
  if (worst?.verdict === "block") return { verdict: "block", reason: worst.reason, steps, merges };
  if (problem) return { verdict: "ask", reason: problem, steps, merges };
  if (worst) return { verdict: worst.verdict, reason: worst.reason, steps, merges };
  return { verdict: "allow", reason: allowed(merges), steps, merges };
}

function allowed(merges: Merge[]): string {
  if (merges.length === 0)
    return "Nothing here merges a pull request or changes a protected branch.";
  if (merges.some((m) => m.result?.state !== "passed")) {
    return "It merges only after the checks have passed.";
  }
  const names = [
    ...new Set(
      merges.map((m) => `PR ${m.result?.number ?? m.target} of ${m.result?.repo ?? m.repo}`),
    ),
  ];
  return names.length === 1
    ? `The checks of ${names[0]} have passed.`
    : `The checks of ${names.slice(0, -1).join(", ")} and ${names.at(-1)} have passed.`;
}
