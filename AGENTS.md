# Rules for agents working on this code

- Never run a command that the guard is given. `src/` only reads text. `src/gh-workspace.ts` may call `gh pr checks` and read-only `git`, nothing else.
- Never turn "cannot be read" into "allow". If you are not sure, the verdict is "ask".
- Do not change an expected verdict in `evals/commands/` to hide a miss. Never rewrite `evals/results/heldout-first.json`.
- Numbers in the README come from `pnpm evals`. Do not type them by hand.
- No runtime dependencies in `src/`. No network calls and no analytics on the page.
- Found a command it reads wrongly? Add a test to `test/review.test.ts` first.
- Before a commit: `pnpm typecheck && pnpm lint && pnpm test && pnpm evals:check && pnpm build`.

| Path | What it is |
|---|---|
| `src/parse.ts` | Text to tree |
| `src/walk.ts` | Follows every way the command can go, with folder and variables |
| `src/programs.ts`, `src/github.ts` | Rules per program |
| `bin/command-guard.ts` | The Claude Code hook |
| `page/` | The browser page |
