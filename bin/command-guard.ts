#!/usr/bin/env node
// A Claude Code PreToolUse hook for the Bash tool. It reads the hook JSON on stdin.
//   exit 0, no output      nothing to object to; the normal permission rules go on
//   exit 0 with "ask"      a person has to decide
//   exit 2                 blocked, with the reason on stderr
// Anything that goes wrong in here ends in exit 2.
import { readFileSync } from "node:fs";
import { ghWorkspace } from "../src/gh-workspace.ts";
import { review } from "../src/index.ts";

function block(reason: string): never {
  process.stderr.write(`Blocked by command-guard. ${reason}\n`);
  process.exit(2);
}

try {
  const input = JSON.parse(readFileSync(0, "utf8"));
  if (typeof input?.tool_name !== "string") block("The hook input has no tool name.");
  if (input.tool_name === "Bash") {
    const command = input.tool_input?.command;
    if (typeof command !== "string") block("The hook input has no command.");
    const names = (process.env.COMMAND_GUARD_PROTECTED ?? "main,master").split(",");
    const report = review(command, {
      cwd: typeof input.cwd === "string" ? input.cwd : process.cwd(),
      workspace: ghWorkspace(names.map((n) => n.trim()).filter(Boolean)),
    });
    if (report.verdict === "block") block(report.reason);
    if (report.verdict === "ask") {
      const hookSpecificOutput = {
        hookEventName: "PreToolUse",
        permissionDecision: "ask",
        permissionDecisionReason: `command-guard: ${report.reason}`,
      };
      process.stdout.write(`${JSON.stringify({ hookSpecificOutput })}\n`);
    }
  }
} catch (error) {
  block(`The guard itself failed: ${error instanceof Error ? error.message : String(error)}`);
}
