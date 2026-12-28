import { cut, type Field, HOLE, readFlags } from "./flags.ts";
import { type Call, type Finding, find, type Merge, quote, unchanged } from "./report.ts";
import { either, type Outcome, type State, withChanges } from "./state.ts";
import { type CheckResult, resolvePath } from "./workspace.ts";

const DEFAULT_PROTECTED = ["main", "master"];

// Merging a pull request ----------------------------------------------------------------------

interface MergeRequest {
  target: string | null;
  repo: string | null;
  admin: boolean;
}

const nameOf = (merge: Merge) => {
  const number = merge.result?.number;
  const repo = merge.result?.repo ?? merge.repo;
  const what =
    number !== undefined
      ? `PR ${number}`
      : merge.target === null
        ? "the PR of the current branch"
        : /^\d+$/.test(merge.target)
          ? `PR ${merge.target}`
          : `the PR of branch ${merge.target}`;
  return repo ? `${what} of ${repo}` : what;
};

const list = (names: string[] | undefined) => (names?.length ? ` (${names.join(", ")})` : "");

function passedKeys(state: State, target: string | null, repo: string | null, r: CheckResult) {
  const keys = [`${repo ?? `in ${state.shell.cwd}`}|${target}`];
  if (r.repo && r.number !== undefined) keys.push(`${r.repo}|${r.number}`);
  return keys;
}

/** Finds the pull request, looks up its checks and reports what a merge would do. */
function judgeMerge(call: Call, state: State, request: MergeRequest): Finding | null {
  const { step } = call;
  const text = quote(step.text);
  const { cwd, cwdWhy } = state.shell;
  let { target, repo } = request;

  const url = target?.match(/^https?:\/\/([^/]+)\/([^/]+\/[^/]+)\/pull\/(\d+)(?:[/?#].*)?$/);
  if (url) {
    repo = url[1] === "github.com" ? (url[2] as string) : `${url[1]}/${url[2]}`;
    target = url[3] as string;
  }
  target = target?.replace(/^#(?=\d+$)/, "") ?? null;
  if (target !== null && /^\d+$/.test(target)) target = String(Number(target));
  if (repo === null && Object.hasOwn(state.shell.vars, "GH_REPO")) {
    const set = state.shell.vars.GH_REPO;
    if (!set || !state.shell.exported.includes("GH_REPO")) {
      step.says = "Merge a pull request";
      return ["ask", `GH_REPO picks the repository for ${text}, and its value is unknown.`];
    }
    repo = set;
  }
  const merge: Merge = { target, repo, folder: cwd, result: null };
  const add = () => {
    if (!step.merges.some((m) => JSON.stringify(m) === JSON.stringify(merge))) {
      step.merges.push(merge);
    }
    step.says = `Merge ${nameOf(merge)}`;
  };

  if (repo === null && cwd === null) {
    add();
    return [
      "ask",
      `The folder comes from ${quote(cwdWhy)}, so nobody can tell which repository ${text} would hit.`,
    ];
  }
  const moved = ["GH_HOST", "GIT_DIR", "GH_CONFIG_DIR", "GIT_WORK_TREE"].find((name) =>
    Object.hasOwn(state.shell.vars, name),
  );
  if (repo === null && (state.changes.remotes || moved)) {
    add();
    return [
      "ask",
      `${quote(state.changes.remotes ?? `${moved}=`)} changes which repository ${text} would hit.`,
    ];
  }
  if (target === null) {
    const root = cwd === null ? null : (call.walker.workspace.repositoryAt(cwd)?.root ?? cwd);
    if (root === null) {
      add();
      return ["ask", `${text} merges the current branch, and the folder is unknown.`];
    }
    if (Object.hasOwn(state.changes.branches, root)) {
      target = state.changes.branches[root] ?? null;
      if (target === null) {
        add();
        return ["ask", `An earlier step switches branch, so the PR of ${text} is unknown.`];
      }
    }
  }

  const result = call.walker.workspace.checks({ folder: cwd, repo, target });
  merge.result = result;
  merge.target = target;
  add();
  const pr = nameOf(merge);
  if (request.admin) {
    return ["block", `"--admin" in ${text} merges ${pr} even when its checks fail.`];
  }
  const waited = passedKeys(state, target, repo, result).some((k) =>
    state.changes.passed.includes(k),
  );
  if (waited) return null;
  switch (result.state) {
    case "failed":
      return ["block", `${text} would merge ${pr}, and its checks failed${list(result.names)}.`];
    case "running":
      return [
        "block",
        `${text} would merge ${pr}, and its checks are still running${list(result.names)}.`,
      ];
    case "unknown":
      return [
        "block",
        `${text} would merge ${pr}, and nothing shows that its checks passed${result.why ? `: ${result.why}` : ""}.`,
      ];
    case "none":
      return ["ask", `${text} would merge ${pr}, which has no checks at all.`];
    case "passed":
      if (state.changes.pushed) {
        return [
          "ask",
          `${quote(state.changes.pushed)} sends new code first, so the passed checks of ${pr} are about older code.`,
        ];
      }
      return null;
  }
}

function checkMerge(call: Call, state: State, request: MergeRequest): void {
  const finding = judgeMerge(call, state, request);
  if (finding) find(call.step, ...finding);
}

// gh ------------------------------------------------------------------------------------------

const GH_KNOWN = new Set(
  `accessibility actions agent-task alias api attestation auth browse cache co codespace completion config
   copilot environment exit-codes extension formatting gist gpg-key help issue label licenses mintty org pr
   preview project release repo ruleset run search secret skill ssh-key status variable version
   workflow`.split(/\s+/),
);
const GH_PR_SAFE = new Set(
  "checks close comment create diff edit list lock new ls ready reopen review revert status unlock view".split(
    " ",
  ),
);
const MERGE_FLAGS = {
  values: [
    "R",
    "repo",
    "A",
    "author-email",
    "b",
    "body",
    "F",
    "body-file",
    "match-head-commit",
    "t",
    "subject",
  ],
  switches: "admin auto d delete-branch disable-auto m merge r rebase s squash help h".split(" "),
};

/** The first word that is not a flag, skipping `-R x`, which gh accepts in front too. */
function subcommand(args: Field[]): { name: Field | null; before: Field[]; rest: Field[] } {
  for (let i = 0; i < args.length; i++) {
    const { value } = args[i] as Field;
    if (value === "-R" || value === "--repo") i++;
    else if (value === null || !value.startsWith("-")) {
      return { name: args[i] as Field, before: args.slice(0, i), rest: args.slice(i + 1) };
    }
  }
  return { name: null, before: args, rest: [] };
}

export function gh(call: Call, args: Field[]): Outcome {
  const { step, state } = call;
  const top = subcommand(args);
  if (!top.name) return unchanged(state);
  if (top.name.value === null) {
    find(step, "ask", `${quote(top.name.raw)} decides what gh does, and its value is unknown.`);
    return unchanged(state);
  }
  if (top.name.value === "pr") return pr(call, [...top.before, ...top.rest]);
  if (top.name.value === "co") return switched(state, call, null);
  if (top.name.value === "api") return api(call, top.rest);
  const sub = subcommand(top.rest).name;
  if (!GH_KNOWN.has(top.name.value)) {
    find(
      step,
      "ask",
      `"gh ${top.name.value}" is not a gh command this guard knows. It could be a shortcut for a merge.`,
    );
  } else if (top.name.value === "extension" && sub?.value === "exec") {
    find(step, "ask", `${quote(step.text)} runs an added program that is not readable here.`);
  } else if (top.name.value === "workflow" && args.some((a) => /merge/i.test(a.shape))) {
    find(step, "ask", `${quote(step.text)} starts a workflow named after a merge.`);
  } else if (top.name.value === "repo") {
    if (sub?.value === "set-default") return unchanged(withChanges(state, { remotes: step.text }));
    if (sub?.value === "clone" || sub?.value === "create" || sub?.value === "fork") {
      return unchanged(withChanges(state, { cloned: true }));
    }
  }
  return unchanged(state);
}

function pr(call: Call, args: Field[]): Outcome {
  const { step, state } = call;
  const { name, before, rest } = subcommand(args);
  if (!name) return unchanged(state);
  if (name.value === null) {
    find(step, "ask", `${quote(name.raw)} decides what "gh pr" does, and its value is unknown.`);
    return unchanged(state);
  }
  const all = [...before, ...rest];
  if (name.value === "checkout") return switched(state, call, null);
  if (name.value === "create" || name.value === "new" || name.value === "update-branch") {
    return unchanged(withChanges(state, { pushed: step.text }));
  }
  if (name.value === "checks") return checks(call, all);
  if (name.value !== "merge") {
    if (!GH_PR_SAFE.has(name.value)) {
      find(step, "ask", `"gh pr ${name.value}" is not a gh command this guard knows.`);
    }
    return unchanged(state);
  }

  const flags = readFlags(all, MERGE_FLAGS);
  if (flags.has("help", "h")) {
    step.says = "Show the help for merging";
    return unchanged(state);
  }
  if (flags.has("disable-auto")) {
    step.says = "Turn auto-merge off";
    return unchanged(state);
  }
  step.says = "Merge a pull request";
  const repo = flags.get("R", "repo").at(-1);
  if (repo?.value === null) {
    find(step, "ask", `${quote(repo.raw)} picks the repository, and its value is unknown.`);
  }
  for (const field of [...flags.open, ...flags.strange]) {
    const why = field.value === null ? "its value is unknown" : "gh has no such flag";
    find(step, "ask", `${quote(field.raw)} is part of a merge, and ${why}.`);
  }
  const admin = flags.get("admin").some((f) => f.value !== "false") && flags.has("admin");
  const targets = flags.words.length ? flags.words : [null];
  for (const word of targets) {
    if (word && word.value === null) {
      find(step, "ask", `${quote(word.raw)} says which PR to merge, and its value is unknown.`);
      if (admin) find(step, "block", `"--admin" in ${quote(step.text)} skips the checks.`);
    } else if (repo?.value !== null) {
      checkMerge(call, state, { target: word?.value ?? null, repo: repo?.value ?? null, admin });
    }
  }
  return unchanged(state);
}

/** `gh pr checks` ends well only when every check passed, so what follows `&&` may rely on it. */
function checks(call: Call, args: Field[]): Outcome {
  const { state, walker } = call;
  const flags = readFlags(args, {
    values: ["R", "repo", "i", "interval"],
    switches: ["watch", "fail-fast"],
  });
  const target = flags.words[0]?.value;
  const repo = flags.get("R", "repo").at(-1);
  const clear =
    flags.strange.length === 0 &&
    flags.open.length === 0 &&
    flags.words.length === 1 &&
    typeof target === "string" &&
    repo?.value !== null &&
    (repo || (state.shell.cwd !== null && !state.changes.remotes)) &&
    !Object.hasOwn(state.shell.vars, "GH_REPO");
  if (!clear) return unchanged(state);
  const name = repo?.value ?? null;
  const result = walker.workspace.checks({ folder: state.shell.cwd, repo: name, target });
  const keys = passedKeys(state, target, name, result);
  return {
    ok: [withChanges(state, { passed: [...state.changes.passed, ...keys], pushed: null })],
    fail: [state],
  };
}

// The GitHub API ------------------------------------------------------------------------------

function api(call: Call, args: Field[]): Outcome {
  const { step, state } = call;
  const flags = readFlags(args, {
    values:
      "X method f raw-field F field H header input q jq t template hostname cache p preview".split(
        " ",
      ),
    switches: "paginate i include silent slurp verbose help h".split(" "),
  });
  if (flags.has("help", "h")) return unchanged(state);
  const fields = flags.get("f", "raw-field", "F", "field");
  const files = flags.get("input");
  const asked = flags.get("X", "method").at(-1);
  const method = asked ? asked.value : fields.length + files.length > 0 ? "POST" : "GET";
  if (flags.open.length > 0) {
    find(
      step,
      "ask",
      `${quote(flags.open[0]?.raw ?? "")} is part of a GitHub API call, and its value is unknown.`,
    );
    return unchanged(state);
  }
  return request(call, method, flags.words[0]?.shape ?? "", { fields, unread: files.length > 0 });
}

interface Body {
  fields: Field[];
  /** The body comes from a file or from a value that cannot be read. */
  unread: boolean;
}

/** One call to the GitHub REST or GraphQL API, by gh or curl. A null method cannot be told. */
export function request(call: Call, method: string | null, url: string, body: Body): Outcome {
  const { step, state } = call;
  const text = quote(step.text);
  const verb = method?.toUpperCase() ?? null;
  const path = url
    .replace(/^https?:\/\/[^/]+\/(?:api\/v3\/)?/, "")
    .replace(/^\/+/, "")
    .replace(/[?#].*$/, "");

  if (/(?:^|\/)graphql$/.test(path)) {
    const query = body.fields.map((f) => f.shape).join("\n");
    const change =
      /\b(mergePullRequest|enablePullRequestAutoMerge|enqueuePullRequest|mergeBranch|createCommitOnBranch|updateRefs?)\b/.exec(
        query,
      );
    if (change) {
      step.says = "Change a repository through the GitHub API";
      find(
        step,
        "ask",
        `"${change[1]}" names its target by an id, so the pull request cannot be read from ${text}.`,
      );
    } else if (body.unread || query.includes(HOLE) || /(?:^|=)@/m.test(query)) {
      find(step, "ask", `The query sent by ${text} is not readable here, and it could be a merge.`);
    }
    return unchanged(state);
  }
  if (verb === "GET" || verb === "HEAD") return unchanged(state);

  const fieldOf = (name: string): string | null | undefined => {
    const field = body.fields.findLast((f) => f.shape.startsWith(`${name}=`));
    if (field) return cut(field, name.length + 1).value;
    for (const f of body.fields) {
      const json = new RegExp(`"${name}"\\s*:\\s*"([^"]*)"`).exec(f.shape)?.[1];
      if (json !== undefined) return json.includes(HOLE) ? null : json;
    }
    return body.unread ||
      body.fields.some((f) => f.shape.startsWith(HOLE) || f.shape.startsWith("@"))
      ? null
      : undefined;
  };
  const [, owner, repoName, rest] = /^repos\/([^/]+)\/([^/]+)\/(.+?)\/?$/.exec(path) ?? [];
  if (!owner || !repoName || !rest) {
    if (path.includes(HOLE) || path === "") {
      step.says = "Call the GitHub API";
      find(
        step,
        "ask",
        `The address in ${text} is not readable here, and the call can change things.`,
      );
    }
    return unchanged(state);
  }
  const own = /^(?:\{owner\}|:owner)$/.test(owner);
  const repo = own ? null : `${owner}/${repoName}`;
  if ((repo?.includes(HOLE) || rest.includes(HOLE)) && /merge|refs|contents|\0/.test(rest)) {
    step.says = "Change a repository through the GitHub API";
    find(step, "ask", `The address in ${text} holds an unknown value, and the call can merge.`);
    return unchanged(state);
  }

  const merge = /^pulls\/(\d+)\/merge$/.exec(rest);
  if (merge) {
    if (verb === null) {
      step.says = "Maybe merge a pull request";
      find(step, "ask", `The method in ${text} is unknown. With PUT it merges.`);
    } else if (verb === "PUT") {
      checkMerge(call, state, { target: merge[1] as string, repo, admin: false });
    }
    return unchanged(state);
  }
  if (/^pulls\/\d+\/update-branch$/.test(rest)) {
    return unchanged(withChanges(state, { pushed: step.text }));
  }
  const protectedNames = protectedAt(call, state);
  const direct = (branch: string | null, how: string) => {
    step.says = `${how} through the GitHub API`;
    if (branch === null) find(step, "ask", `${text} changes a branch that cannot be read here.`);
    else if (protectedNames.includes(branch)) {
      find(step, "block", `${text} changes the protected branch ${branch} without a pull request.`);
    }
  };
  if (rest === "merges") direct(fieldOf("base") ?? null, "Merge a branch");
  const ref = /^git\/refs\/heads\/(.+)$/.exec(rest);
  if (ref) direct(ref[1] as string, "Move a branch");
  if (rest.startsWith("contents/")) {
    const branch = fieldOf("branch");
    direct(branch === undefined ? (protectedNames[0] ?? "main") : branch, "Write a file");
  }
  return unchanged(state);
}

export function curl(call: Call, args: Field[]): Outcome {
  const { step, state } = call;
  const flags = readFlags(args, {
    values:
      `X request d data data-raw data-binary data-ascii data-urlencode json F form T upload-file H header o output
       u user A user-agent e referer b cookie c cookie-jar m max-time w write-out K config url x proxy
       connect-timeout retry retry-delay retry-max-time cacert cert key resolve E r range C max-redirs
       limit-rate D dump-header oauth2-bearer variable`.split(/\s+/),
    switches:
      `f fail s silent S show-error L location k insecure i include I head v verbose O remote-name J
       remote-header-name compressed G get g globoff N no-buffer n netrc 4 6 # progress-bar fail-with-body
       http1.1 http2 retry-all-errors retry-connrefused create-dirs h help V version Z parallel`.split(
        /\s+/,
      ),
  });
  const output = flags.get("o", "output").at(-1)?.value;
  const urls = [...flags.words, ...flags.get("url")];
  const saved = flags.has("O") ? urls.map((u) => u.shape.split("/").at(-1) ?? "") : [];
  const written = [...state.changes.written, ...saved, ...(output ? [output] : [])];
  const after = unchanged(withChanges(state, { written }));
  if (flags.open.length > 0) {
    const [open] = flags.open;
    // An address in quotes cannot turn into a flag that matters: a plain read stays a read.
    const plainRead = args.every(
      (a) => !a.several && !/^-(?:X|d|-request|-data|-json|T|F)/.test(a.shape),
    );
    if (!plainRead) {
      find(
        step,
        "ask",
        `${quote(open?.raw ?? "")} decides what curl sends and where, and its value is unknown.`,
      );
    }
    return after;
  }
  if (flags.has("K", "config")) {
    find(
      step,
      "ask",
      `${quote(step.text)} reads its settings from a file that is not in the command.`,
    );
    return after;
  }
  const data = flags.get(
    "d",
    "data",
    "data-raw",
    "data-binary",
    "data-ascii",
    "json",
    "F",
    "form",
    "data-urlencode",
  );
  const asked = flags.get("X", "request").at(-1);
  const method = asked
    ? asked.value
    : flags.has("T", "upload-file")
      ? "PUT"
      : data.length > 0 && !flags.has("G", "get")
        ? "POST"
        : "GET";
  for (const url of urls) {
    const github =
      /^(?:https?:\/\/)?(?:api\.github\.com|[^/\0]+\/api\/(?:v3|graphql))(?:\/|$)/i.test(url.shape);
    const hidden = /^(?:https?:\/\/)?[^/]*\0/.test(url.shape);
    if (github) {
      const address = url.shape.replace(/^(?!https?:)/i, "https://");
      request(call, method, address, { fields: data, unread: false });
    } else if (hidden && method?.toUpperCase() !== "GET") {
      find(
        step,
        "ask",
        `The address in ${quote(step.text)} is unknown, and the call can change things.`,
      );
    }
  }
  return after;
}

// git -----------------------------------------------------------------------------------------

const GIT_KNOWN = new Set(
  `add am annotate apply archive bisect blame branch bundle cat-file check-attr check-ignore checkout
   cherry cherry-pick citool clean clone commit config count-objects describe diff diff-files diff-index
   diff-tree difftool fast-export fetch for-each-ref format-patch fsck gc grep gui hash-object help init
   log ls-files ls-remote ls-tree lfs maintenance merge merge-base merge-file merge-tree mergetool mv
   name-rev notes pack-refs prune pull push range-diff read-tree rebase reflog remote repack replace
   rerere reset restore rev-list rev-parse revert rm shortlog show show-branch show-ref sparse-checkout
   stash status submodule switch symbolic-ref tag update-index update-ref var verify-commit version
   whatchanged worktree write-tree`.split(/\s+/),
);

export function git(call: Call, args: Field[]): Outcome {
  const { step } = call;
  let { state } = call;
  let folder = state.shell.cwd;
  let elsewhere = false;
  let i = 0;
  for (; i < args.length; i++) {
    const arg = args[i] as Field;
    const name = arg.shape;
    if (name === "-C") {
      const to = args[++i]?.value ?? null;
      folder =
        to === null || (folder === null && !to.startsWith("/"))
          ? null
          : resolvePath(folder ?? "/", to);
    } else if (/^--(?:git-dir|work-tree|namespace)/.test(name)) {
      elsewhere = true;
      if (!name.includes("=")) i++;
    } else if (name === "-c" || name === "--config-env" || name === "--exec-path") i++;
    else if (!name.startsWith("-")) break;
  }
  const sub = args[i];
  if (!sub) return unchanged(state);
  if (sub.value === null) {
    find(step, "ask", `${quote(sub.raw)} decides what git does, and its value is unknown.`);
    return unchanged(state);
  }
  const rest = args.slice(i + 1);
  const original = state;
  state = { ...state, shell: { ...state.shell, cwd: elsewhere ? null : folder } };
  const keep = (o: Outcome): Outcome => ({
    ok: o.ok.map((s) => ({ ...s, shell: original.shell })),
    fail: o.fail.map((s) => ({ ...s, shell: original.shell })),
  });
  switch (sub.value) {
    case "push":
      return keep(push(call, state, rest));
    case "checkout":
    case "switch":
      return keep(checkout(call, state, sub.value, rest));
    case "clone":
    case "init":
    case "worktree":
      return unchanged(withChanges(original, { cloned: true }));
    case "remote":
      if (rest[0] && !/^(?:-v|show|get-url|update|prune)$/.test(rest[0].shape)) {
        return unchanged(withChanges(original, { remotes: step.text }));
      }
      return unchanged(original);
    case "config":
      if (rest.some((f) => /^(?:remote|url|branch|push|include|gh)[.\w]/i.test(f.shape))) {
        return unchanged(withChanges(original, { remotes: step.text }));
      }
      return unchanged(original);
    case "clean":
      return unchanged(withChanges(original, { moved: true }));
    case "submodule":
      return rest.some((f) => f.value === "foreach")
        ? call.hidden("runs a command in every submodule")
        : unchanged(original);
    case "rebase":
      return rest.some((f) => /^(?:-x|--exec)/.test(f.shape))
        ? call.hidden("runs a command for every commit")
        : unchanged(original);
    case "bisect":
      return rest[0]?.value === "run"
        ? call.hidden("runs a command for every commit")
        : unchanged(original);
  }
  if (!GIT_KNOWN.has(sub.value)) {
    find(
      step,
      "ask",
      `"git ${sub.value}" is not a git command this guard knows. It could be a shortcut.`,
    );
  }
  return unchanged(original);
}

const protectedAt = (call: Call, state: State): string[] =>
  (state.shell.cwd !== null &&
    call.walker.workspace.repositoryAt(state.shell.cwd)?.protectedBranches) ||
  DEFAULT_PROTECTED;

function push(call: Call, state: State, args: Field[]): Outcome {
  const { step } = call;
  const text = quote(step.text);
  const flags = readFlags(args, {
    values: ["o", "push-option", "repo", "receive-pack", "exec"],
    switches:
      `all branches mirror tags follow-tags d delete n dry-run f force force-with-lease force-if-includes
      u set-upstream q quiet v verbose progress no-verify verify atomic no-atomic prune porcelain thin no-thin
      signed no-signed recurse-submodules 4 6 ipv4 ipv6 h help`.split(/\s+/),
  });
  if (flags.has("n", "dry-run", "h", "help")) return unchanged(state);
  const after = unchanged(withChanges(state, { pushed: step.text, passed: [] }));
  for (const f of flags.open) {
    find(step, "ask", `${quote(f.raw)} is part of a push, and its value is unknown.`);
  }
  if (flags.has("all", "branches", "mirror")) {
    step.says = "Push every branch";
    find(step, "block", `${text} pushes every branch, the protected ones too.`);
    return after;
  }
  const names = protectedAt(call, state);
  const { cwd } = state.shell;
  const repository = cwd === null ? null : call.walker.workspace.repositoryAt(cwd);
  const root = repository?.root ?? cwd ?? "";
  const current = Object.hasOwn(state.changes.branches, root)
    ? (state.changes.branches[root] ?? null)
    : (repository?.branch ?? null);
  const onto = (branch: string | null, raw: string) => {
    if (branch === null) {
      step.says = "Push the current branch";
      find(
        step,
        "ask",
        `${quote(raw)} pushes the current branch, and which one that is cannot be read here.`,
      );
    } else if (names.includes(branch)) {
      step.says = `Push straight to ${branch}`;
      find(step, "block", `${text} changes the protected branch ${branch} without a pull request.`);
    } else {
      step.says = `Push the branch ${branch}`;
    }
  };
  // With --repo the first word is already a branch.
  const specs = flags.has("repo") ? flags.words : flags.words.slice(1);
  if (specs.length === 0) {
    if (!flags.has("tags")) onto(current, step.text);
    return after;
  }
  for (let i = 0; i < specs.length; i++) {
    const spec = specs[i] as Field;
    if (spec.value === "tag") {
      i++;
      continue;
    }
    if (spec.value === null) {
      const target = spec.shape.replace(/^\+/, "").split(":").at(-1) ?? "";
      if (!target.includes(HOLE) && !/[*?[{]/.test(target) && target) {
        onto(target.replace(/^refs\/heads\//, ""), spec.raw);
      } else {
        find(
          step,
          "ask",
          `${quote(spec.raw)} says which branch to push, and its value is unknown.`,
        );
      }
      continue;
    }
    const target = spec.value.replace(/^\+/, "").split(":").at(-1) ?? "";
    if (target === "") {
      find(step, "block", `${quote(spec.value)} pushes every branch with a matching name.`);
    } else if (target === "HEAD" || target === "@") onto(current, spec.value);
    else if (!target.startsWith("refs/tags/"))
      onto(target.replace(/^refs\/heads\//, ""), spec.value);
  }
  return after;
}

/** After a switch the current branch is the new one. A failed switch leaves the old one. */
function switched(state: State, call: Call, branch: string | null): Outcome {
  const { cwd } = state.shell;
  if (cwd === null) return unchanged(state);
  const root = call.walker.workspace.repositoryAt(cwd)?.root ?? cwd;
  const next = withChanges(state, { branches: { ...state.changes.branches, [root]: branch } });
  return { ok: [next], fail: [state] };
}

function checkout(call: Call, state: State, kind: string, args: Field[]): Outcome {
  const create = args.findIndex((a) =>
    /^(?:-b|-B|-c|-C|--create|--force-create|--orphan)$/.test(a.shape),
  );
  if (create !== -1) return switched(state, call, args[create + 1]?.value ?? null);
  if (args.some((a) => a.value === "--")) return unchanged(state);
  const words = args.filter((a) => !/^-./.test(a.shape));
  if (words.length !== 1) return words.length === 0 ? unchanged(state) : either(state);
  const [word] = words;
  const branch = word?.value === "-" ? null : (word?.value ?? null);
  const after = switched(state, call, branch);
  const sure = kind === "switch" || branch === null || protectedAt(call, state).includes(branch);
  // `git checkout name` can also restore a file with that name, and then the branch stays.
  return sure ? after : { ok: [...after.ok, state], fail: [state] };
}
