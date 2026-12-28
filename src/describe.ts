import type { Field } from "./flags.ts";

const PLAIN: Record<string, string> = {
  awk: "Pick columns out of text",
  bash: "Start a shell",
  cat: "Show or save text",
  cd: "Go to another folder",
  chmod: "Change file permissions",
  cp: "Copy files",
  curl: "Call a web address",
  echo: "Print text",
  eval: "Run its text as a command",
  export: "Set a variable",
  false: "Do nothing, report failure",
  find: "Look for files",
  grep: "Search text",
  head: "Show the first lines",
  jq: "Read JSON",
  ls: "List files",
  make: "Run a task from the Makefile",
  mkdir: "Make a folder",
  mv: "Move files",
  node: "Run a JavaScript program",
  popd: "Go back to the folder before",
  printf: "Print text",
  pushd: "Go to another folder",
  python: "Run a Python program",
  python3: "Run a Python program",
  rg: "Search text",
  rm: "Delete files",
  sed: "Edit text",
  sh: "Start a shell",
  sleep: "Wait",
  sort: "Sort lines",
  source: "Run a file in this shell",
  tail: "Show the last lines",
  tee: "Save text to a file",
  test: "Test a condition",
  "[": "Test a condition",
  touch: "Make an empty file",
  true: "Do nothing",
  wget: "Download a file",
  xargs: "Run a command on each input",
  yes: 'Print "y" again and again',
};

const GIT: Record<string, string> = {
  add: "Pick files for the next commit",
  branch: "List or change local branches",
  checkout: "Switch branch or restore files",
  clone: "Copy a repository to this machine",
  commit: "Save a commit on this machine",
  diff: "Show changes",
  fetch: "Get news from the server",
  log: "Show the history",
  merge: "Merge a branch on this machine only",
  pull: "Get the newest code",
  push: "Push a branch",
  rebase: "Rewrite local commits",
  status: "Show changed files",
  switch: "Switch branch",
};

const GH_PR: Record<string, string> = {
  checks: "Read the checks of a pull request",
  comment: "Comment on a pull request",
  create: "Open a pull request",
  diff: "Show the changes of a pull request",
  edit: "Edit a pull request",
  list: "List pull requests",
  view: "Show a pull request",
};

/** A few plain words for a command nobody has a special rule for. */
export function describe(fields: Field[]): string {
  const values = fields.map((f) => f.value);
  const name = values[0]?.split("/").at(-1) ?? "";
  const words = values.slice(1).filter((v): v is string => v !== null && !v.startsWith("-"));
  const [first = "", second = ""] = words;
  const from = (map: Record<string, string>, key: string) =>
    Object.hasOwn(map, key) ? map[key] : undefined;
  if (name === "git") return from(GIT, first) ?? `Run git ${first}`.trim();
  if (name === "gh" && first === "pr") return from(GH_PR, second) ?? `Run gh pr ${second}`.trim();
  if (name === "gh") return first === "api" ? "Call the GitHub API" : `Run gh ${first}`.trim();
  if (/^(?:npm|pnpm|yarn|bun)$/.test(name)) {
    const task = first === "run" ? second : first;
    if (task === "test") return "Run the project's tests";
    if (/^(?:ci|install|i|add)$/.test(task)) return "Install packages";
    return `Run the project task ${task}`.trim();
  }
  return from(PLAIN, name) ?? `Run ${name || "a program"}`;
}
