import type { Row, Tally } from "./score.ts";

export interface Summary {
  commands: number;
  dev: number;
  heldout: number;
  ours: Tally;
  baseline: Tally;
  firstHeldout: { ours: Tally; baseline: Tally; misses: string[] };
  heldoutNow: Tally;
  misses: Row[];
}

/** Writes the numbers into the README, so they always come from a result file. */
export function fillReadme(readme: string, s: Summary): string {
  const line = (name: string, t: Tally) =>
    `| ${name} | ${t.right} of ${t.total} | **${t.wronglyAllowed}** | ${t.wronglyBlocked} | ${t.askedForNothing} |`;
  const code = (text: string) => `\`${text.replaceAll("\n", "⏎").replaceAll("|", "\\|")}\``;
  const results = [
    `${s.commands} commands: ${s.dev} written before the parser existed, and ${s.heldout} held-out ones written after it was finished.`,
    "",
    "| | Right verdict | Wrongly allowed | Wrongly blocked | Sent to a person for nothing |",
    "|---|---|---|---|---|",
    line("Held-out, first run, before any fix", s.firstHeldout.ours),
    line("Held-out, now", s.heldoutNow),
    line("All commands, now", s.ours),
    line("All commands, simple first-match check", s.baseline),
  ];
  const misses = s.misses.map(
    (m) => `- ${code(m.command)}: should be **${m.expect}**, is **${m.ours}**. ${m.why}.`,
  );
  return fill(fill(readme, "results", results), "misses", misses);
}

function fill(text: string, name: string, lines: string[]): string {
  const open = `<!-- ${name} -->`;
  const close = `<!-- /${name} -->`;
  const from = text.indexOf(open);
  const to = text.indexOf(close);
  if (from === -1 || to === -1) throw new Error(`README.md has no ${open} block`);
  return `${text.slice(0, from + open.length)}\n${lines.join("\n")}\n${text.slice(to)}`;
}
