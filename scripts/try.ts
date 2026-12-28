// Usage: pnpm try 'cd ../site && gh pr merge 12'
// Reads a command against the made-up workspace. Nothing is run.
import { DEMO_START, demoWorkspace } from "../src/demo-workspace.ts";
import { review } from "../src/index.ts";

const command = process.argv.slice(2).join(" ");
if (!command) {
  console.error(
    "Give a command in quotes, for example: pnpm try 'gh pr merge 12 && gh pr merge 13'",
  );
  process.exit(1);
}
const report = review(command, { cwd: DEMO_START, workspace: demoWorkspace() });
console.log(`${report.verdict.toUpperCase()}  ${report.reason}\n`);
for (const step of report.steps) {
  const folders = step.folders.map((f) => f ?? "unknown folder").join(" or ");
  console.log(`${step.verdict.padEnd(5)}  ${folders}  ${step.text.replaceAll("\n", "⏎")}`);
  console.log(`       ${step.says}`);
}
