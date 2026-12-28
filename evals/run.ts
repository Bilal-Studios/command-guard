import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { dev } from "./commands/dev.ts";
import { heldout } from "./commands/heldout.ts";
import type { Case } from "./commands/types.ts";
import { score } from "./score.ts";

// Usage: node evals/run.ts [--check] [--set dev]
// --check fails when a committed result differs from what the code gives now.
// results/heldout-first.json is a record of the first run and is never written again.
const check = process.argv.includes("--check");
const only = process.argv.includes("--set")
  ? process.argv[process.argv.indexOf("--set") + 1]
  : null;
const sets: Record<string, Case[]> = { dev, heldout };

let stale = false;
for (const [name, cases] of Object.entries(sets)) {
  if (only && only !== name) continue;
  const result = score(name, cases);
  const file = new URL(`results/${name}.json`, import.meta.url);
  const text = `${JSON.stringify(result, null, 2)}\n`;
  if (check) {
    if (!existsSync(file) || readFileSync(file, "utf8") !== text) {
      stale = true;
      console.error(`results/${name}.json does not match the code. Run "pnpm evals".`);
    }
  } else {
    writeFileSync(file, text);
  }
  console.log(`\n${name}: ${result.commands} commands`);
  console.table({ "command-guard": result.ours, "first-merge baseline": result.baseline });
  for (const row of result.rows.filter((r) => r.ours !== r.expect)) {
    console.log(
      `  ${row.id}  expected ${row.expect}, got ${row.ours}: ${JSON.stringify(row.command)}`,
    );
    console.log(`      ${row.reason}`);
  }
}
process.exitCode = stale ? 1 : 0;
