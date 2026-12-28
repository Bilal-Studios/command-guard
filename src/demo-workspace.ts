import { type CheckState, resolvePath, type Workspace } from "./workspace.ts";

export interface DemoPullRequest {
  repo: "acme/shop" | "acme/site";
  number: number;
  branch: string;
  title: string;
  state: CheckState;
}

export const DEMO_START = "/work/shop";

/** The made-up workspace that the page and the test set use. `evals/README.md` explains it. */
export const DEMO_PULL_REQUESTS: readonly DemoPullRequest[] = [
  {
    repo: "acme/shop",
    number: 12,
    branch: "fix-cart",
    title: "Fix the cart total",
    state: "passed",
  },
  { repo: "acme/shop", number: 13, branch: "new-checkout", title: "New checkout", state: "failed" },
  {
    repo: "acme/shop",
    number: 14,
    branch: "faster-search",
    title: "Faster search",
    state: "running",
  },
  { repo: "acme/site", number: 12, branch: "new-header", title: "New header", state: "failed" },
  { repo: "acme/site", number: 21, branch: "fix-typo", title: "Fix a typo", state: "passed" },
];

const REPOSITORIES = [
  { root: "/work/shop", name: "acme/shop", branch: "fix-cart", protectedBranches: ["main"] },
  { root: "/work/site", name: "acme/site", branch: "new-header", protectedBranches: ["main"] },
];

export function demoWorkspace(
  pullRequests: readonly DemoPullRequest[] = DEMO_PULL_REQUESTS,
): Workspace {
  const repositoryAt = (folder: string) => {
    const path = resolvePath("/", folder);
    return REPOSITORIES.find((r) => path === r.root || path.startsWith(`${r.root}/`)) ?? null;
  };
  return {
    home: "/home/dev",
    repositoryAt,
    folderExists: (folder) => ["/", "/work", "/work/shop", "/work/site"].includes(folder),
    checks({ folder, repo, target }) {
      const here = folder === null ? null : repositoryAt(folder);
      const name = repo?.replace(/^github\.com\//, "") ?? here?.name;
      if (!name) return { state: "unknown", why: `there is no repository in ${folder}` };
      const wanted = target ?? here?.branch;
      const found = pullRequests.find(
        (p) => p.repo === name && (String(p.number) === wanted || p.branch === wanted),
      );
      if (!found) return { state: "unknown", repo: name, why: "there is no such pull request" };
      const names = found.state === "failed" || found.state === "running" ? ["tests"] : [];
      return { state: found.state, repo: name, number: found.number, names };
    },
  };
}
