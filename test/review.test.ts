import { expect, test } from "vitest";
import { DEMO_START, demoWorkspace } from "../src/demo-workspace.ts";
import { review } from "../src/index.ts";
import { parse } from "../src/parse.ts";

const look = (command: string) => review(command, { cwd: DEMO_START, workspace: demoWorkspace() });

test("every step knows its folder", () => {
  const { steps } = look("npm test && cd ../site && gh pr merge 12");
  expect(steps.map((s) => [s.text, s.folders])).toEqual([
    ["npm test", ["/work/shop"]],
    ["cd ../site", ["/work/shop"]],
    ["gh pr merge 12", ["/work/site"]],
  ]);
});

test("a step inside quotes points at its place in the whole command", () => {
  const command = `bash -c "cd ../site && gh pr merge 12"`;
  const step = look(command).steps.find((s) => s.verdict === "block");
  expect(command.slice(step?.start, step?.end)).toBe("gh pr merge 12");
});

test("when cd may fail, both folders count", () => {
  const { steps } = look("cd maybe; gh pr merge 12");
  expect(steps[1]?.folders).toEqual(["/work/shop/maybe", "/work/shop"]);
});

test("the reason names the part of the command", () => {
  expect(look("gh pr merge 12 && gh pr merge 13").reason).toBe(
    '"gh pr merge 13" would merge PR 13 of acme/shop, and its checks failed (tests).',
  );
});

test.each([
  ["echo 'open", "single quote"],
  ['echo "open', "double quote"],
  ["(ls", '")" is missing'],
  ["if true; then ls", '"fi" is missing'],
  ["cat <<EOF\nx", "heredoc is never closed"],
  ["ls ;; ls", '";"'],
])("text that cannot be read goes to a person: %j", (command, part) => {
  const report = look(command);
  expect(report.verdict).toBe("ask");
  expect(report.reason).toContain(part);
});

test("a commit message in a heredoc is text", () => {
  const command = `git commit -m "$(cat <<'EOF'\nStop gh pr merge 13\n\nIt's a "test" (really)\nEOF\n)"`;
  expect(look(command).verdict).toBe("allow");
});

test("comments, joined lines and quotes are read as bash reads them", () => {
  const [item] = parse(`gh p"r" 'mer'ge \\\n  1\\2 # gh pr merge 13`).items;
  const node = item?.node;
  if (node?.type !== "simple") throw new Error("expected one simple command");
  const text = node.words.map((w) => w.parts.map((p) => ("text" in p ? p.text : "?")).join(""));
  expect(text).toEqual(["gh", "pr", "merge", "12"]);
});

// Found by comparing the guard with a real bash and a fake gh in a closed sandbox.
test("a trap runs at the end, maybe in another folder", () => {
  expect(look('trap "gh pr merge 12" EXIT && cd ../site').verdict).not.toBe("allow");
});
test("sh reads some bash syntax differently", () => {
  expect(look(`sh -c "gh pr merge $'12'"`).verdict).toBe("ask");
  expect(look("sh -c 'pushd ../site; gh pr merge 21'").verdict).toBe("ask");
});
test("arguments of bash -c do not leak out", () => {
  expect(look("f() { bash -c 'true' _ 12\ngh pr merge $1\n}\nf 21").verdict).toBe("block");
});
test("$0 of bash -c is known", () => {
  expect(look(`bash -c 'gh pr merge "$0"' 13`).verdict).toBe("block");
});
test("text kept for later is not let through", () => {
  expect(look("echo 'gh pr merge 13' | at now").verdict).toBe("ask");
});
test("an assignment can fail when its $( ) fails", () => {
  expect(look('if ! x="$(popd)"; then gh pr merge 13; fi').verdict).toBe("block");
});
