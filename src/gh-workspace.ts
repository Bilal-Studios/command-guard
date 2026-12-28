import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import type { CheckResult, PullRequestRef, Repository, Workspace } from "./workspace.ts";

const TIMEOUT = 15_000;

/** Asks `gh` and `git` about the real world. Both are only used to read. */
export function ghWorkspace(protectedBranches: string[]): Workspace {
  const repositories = new Map<string, Repository | null>();
  const git = (folder: string, ...args: string[]): string | null => {
    const run = spawnSync("git", ["-C", folder, ...args], { encoding: "utf8", timeout: TIMEOUT });
    return run.status === 0 ? run.stdout.trim() : null;
  };
  return {
    home: homedir(),
    folderExists: (folder) => existsSync(folder),
    repositoryAt(folder) {
      const known = repositories.get(folder);
      if (known !== undefined) return known;
      const root = git(folder, "rev-parse", "--show-toplevel");
      let repository: Repository | null = null;
      if (root) {
        const main = git(folder, "symbolic-ref", "--short", "refs/remotes/origin/HEAD");
        const extra = main ? [main.replace(/^origin\//, "")] : [];
        repository = {
          root,
          name: "",
          branch: git(folder, "symbolic-ref", "--short", "HEAD"),
          protectedBranches: [...new Set([...protectedBranches, ...extra])],
        };
      }
      repositories.set(folder, repository);
      return repository;
    },
    checks,
  };
}

function checks({ folder, repo, target }: PullRequestRef): CheckResult {
  const about: Pick<CheckResult, "repo" | "number"> = {
    ...(repo ? { repo } : {}),
    ...(target && /^\d+$/.test(target) ? { number: Number(target) } : {}),
  };
  const args = [
    "pr",
    "checks",
    ...(repo ? ["--repo", repo] : []),
    "--json",
    "name,bucket",
    // After "--" a branch name can never be read as a flag.
    ...(target ? ["--", target] : []),
  ];
  const run = spawnSync("gh", args, {
    encoding: "utf8",
    timeout: TIMEOUT,
    ...(folder ? { cwd: folder } : {}),
  });
  if (run.error) {
    const why =
      folder && !existsSync(folder) ? `there is no folder ${folder}` : "gh did not answer";
    return { ...about, state: "unknown", why };
  }
  if (/no checks reported/i.test(run.stderr)) return { ...about, state: "none" };
  let list: unknown;
  try {
    list = JSON.parse(run.stdout);
  } catch {
    const why = run.stderr.trim().split("\n")[0] || "gh gave no answer";
    return { ...about, state: "unknown", why: `gh says "${why.slice(0, 160)}"` };
  }
  if (!Array.isArray(list)) return { ...about, state: "unknown", why: "gh gave an odd answer" };
  if (list.length === 0) return { ...about, state: "none" };
  const named = (...buckets: unknown[]) =>
    list.filter((c) => buckets.includes(c?.bucket)).map((c) => String(c.name));
  const failed = named("fail", "cancel");
  if (failed.length > 0) return { ...about, state: "failed", names: failed };
  const running = named("pending");
  if (running.length > 0) return { ...about, state: "running", names: running };
  if (named("pass", "skipping").length !== list.length) {
    return {
      ...about,
      state: "unknown",
      why: "gh reports a check result this guard does not know",
    };
  }
  return { ...about, state: "passed" };
}
