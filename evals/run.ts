import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { dev } from "./commands/dev.ts";
import { heldout } from "./commands/heldout.ts";
import type { Case } from "./commands/types.ts";
import { fillReadme } from "./readme.ts";
import { type Result, score } from "./score.ts";

// Usage: node evals/run.ts [--check] [--set dev]
// --check fails when a committed result differs from what the code gives now.
// results/heldout-first.json is a record of the first run and is never written again.
const check = process.argv.includes("--check");
const only = process.argv.includes("--set")
  ? process.argv[process.argv.indexOf("--set") + 1]
  : null;
const sets: Record<string, Case[]> = { dev, heldout };

let stale = false;
const store = (path: string, text: string) => {
  const file = new URL(path, import.meta.url);
  if (!check) writeFileSync(file, text);
  else if (!existsSync(file) || readFileSync(file, "utf8") !== text) {
    stale = true;
    console.error(`${path} does not match the code. Run "pnpm evals".`);
  }
};
const json = (value: unknown) => `${JSON.stringify(value, null, 2)}\n`;

for (const [name, cases] of Object.entries(sets)) {
  if (only && only !== name) continue;
  const result = score(name, cases);
  store(`results/${name}.json`, json(result));
  console.log(`\n${name}: ${result.commands} commands`);
  console.table({ "command-guard": result.ours, "first-merge baseline": result.baseline });
  for (const row of result.rows.filter((r) => r.ours !== r.expect)) {
    console.log(
      `  ${row.id}  expected ${row.expect}, got ${row.ours}: ${JSON.stringify(row.command)}`,
    );
    console.log(`      ${row.reason}`);
  }
}

if (!only) {
  const first: Result = JSON.parse(
    readFileSync(new URL("results/heldout-first.json", import.meta.url), "utf8"),
  );
  const all = score("all", [...dev, ...heldout]);
  const misses = (result: Result) => result.rows.filter((r) => r.ours !== r.expect);
  const summary = {
    commands: all.commands,
    dev: dev.length,
    heldout: heldout.length,
    ours: all.ours,
    baseline: all.baseline,
    groups: all.groups,
    firstHeldout: {
      ours: first.ours,
      baseline: first.baseline,
      misses: misses(first).map((r) => r.id),
    },
    heldoutNow: score("heldout", heldout).ours,
    misses: misses(all),
  };
  store("results/summary.json", json(summary));
  const readme = readFileSync(new URL("../README.md", import.meta.url), "utf8");
  store("../README.md", fillReadme(readme, summary));
}
process.exitCode = stale ? 1 : 0;
