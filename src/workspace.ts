export type CheckState =
  /** Every check passed. */
  | "passed"
  | "failed"
  | "running"
  /** The pull request exists and has no checks at all. */
  | "none"
  /** No such pull request, no repository, or the lookup failed. */
  | "unknown";

export interface CheckResult {
  state: CheckState;
  /** `owner/name`, when it is known. */
  repo?: string;
  number?: number;
  /** The checks that failed or still run. */
  names?: string[];
  /** Why the state is unknown, as the end of a sentence. */
  why?: string;
}

export interface PullRequestRef {
  /** The folder gh runs in. Null when the command does not say, and `repo` is set then. */
  folder: string | null;
  /** From -R, a URL or GH_REPO. Null means the repository of the folder. */
  repo: string | null;
  /** Number or branch name. Null means the pull request of the current branch. */
  target: string | null;
}

export interface Repository {
  root: string;
  name: string;
  /** Null when it cannot be told, for example on a detached HEAD. */
  branch: string | null;
  protectedBranches: string[];
}

/** What the guard needs to know about the world. The page uses a made-up one, the hook asks gh and git. */
export interface Workspace {
  repositoryAt(folder: string): Repository | null;
  checks(pullRequest: PullRequestRef): CheckResult;
  /** True only when the folder surely exists now. */
  folderExists(folder: string): boolean;
  home: string | null;
}

export function resolvePath(from: string, to: string): string {
  const out: string[] = [];
  for (const piece of (to.startsWith("/") ? to : `${from}/${to}`).split("/")) {
    if (piece === "..") out.pop();
    else if (piece && piece !== ".") out.push(piece);
  }
  return `/${out.join("/")}`;
}
