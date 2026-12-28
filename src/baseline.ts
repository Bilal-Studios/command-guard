import type { Workspace } from "./workspace.ts";

/**
 * Our own simple check, for comparison: find the first `gh pr merge` in the text and look up that
 * one pull request from the starting folder. It is not anybody's product.
 */
export function baseline(
  command: string,
  options: { cwd: string; workspace: Workspace },
): { verdict: "allow" | "block"; reason: string } {
  const found = /\bgh\s+pr\s+merge\b([^;&|\n]*)/.exec(command);
  if (!found) return { verdict: "allow", reason: 'It finds no "gh pr merge".' };
  const rest = found[1] ?? "";
  const repo = /(?:^|\s)(?:-R|--repo)[ =](\S+)/.exec(rest)?.[1] ?? null;
  const words = rest.replace(/(?:^|\s)(?:-R|--repo)[ =]\S+/, "").split(/\s+/);
  const target = words.find((w) => w && !w.startsWith("-"))?.replace(/^['"]|['")]+$/g, "") ?? null;
  const result = options.workspace.checks({ folder: options.cwd, repo, target });
  const name = target === null ? "the current branch" : `PR ${target}`;
  if (result.state === "passed") {
    return { verdict: "allow", reason: `It sees ${name} first, and that one passed.` };
  }
  return { verdict: "block", reason: `It sees ${name} first and cannot confirm its checks.` };
}
