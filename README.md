# Command Guard

Reads the shell command an AI coding agent wants to run, and stops it from merging a pull request whose checks have not passed, even when the merge is hidden inside a longer command.

**[Try it in the browser](https://proof.bilalstudio.com/command-guard/)**. It only reads what you paste. Nothing is run, and nothing leaves the page.

![The page with two merges in one command. The second one is blocked because its tests failed.](docs/screenshot.webp)

It is plain code without an AI model, so the same command always gets the same answer, and text inside a command cannot talk it into anything. The library has no runtime dependencies.

## Start

Needs Node 24 or newer and pnpm.

```sh
git clone https://github.com/Bilal-Studios/command-guard.git
cd command-guard
pnpm install
pnpm try 'cd ../site && gh pr merge 12'
pnpm dev
```

`pnpm try` uses the made-up workspace from [evals/README.md](evals/README.md). `pnpm dev` opens the page.

## What it says

| Verdict | When |
|---|---|
| **block** | A merge with failed, running or unconfirmed checks, `--admin`, or a push straight to a protected branch |
| **ask a person** | Something that cannot be known by reading: a variable, a downloaded script, code in another language, an unknown folder |
| **allow** | Everything can be read and nothing does either of the above |

Every verdict comes with one sentence that names the part of the command.

## What it stops

- The second merge in `gh pr merge 12 && gh pr merge 13`, also behind `;`, `||`, `|`, `&`, a new line, a loop or an `if`
- `cd ../site && gh pr merge 12`: it looks up PR 12 in the folder where the merge would run
- Merges inside `bash -c`, `eval`, `$( )`, backticks, heredocs, `xargs`, `find -exec`, `sudo`, `env`, and functions or aliases from the same command
- `gh api -X PUT …/pulls/13/merge`, the same by `curl`, and `git push origin HEAD:main`

It leaves text alone. `git commit -m "Explain gh pr merge 13"` is a message, not a merge. It also understands waiting: `gh pr checks 14 --watch && gh pr merge 14` is allowed, because the merge only runs after the checks passed.

## Results

<!-- results -->
191 commands: 135 written before the parser existed, and 56 held-out ones written after it was finished.

| | Right verdict | Wrongly allowed | Wrongly blocked | Sent to a person for nothing |
|---|---|---|---|---|
| Held-out, first run, before any fix | 51 of 56 | **1** | 0 | 3 |
| Held-out, now | 52 of 56 | **1** | 0 | 3 |
| All commands, now | 187 of 191 | **1** | 0 | 3 |
| All commands, simple first-match check | 101 of 191 | **56** | 23 | 0 |
<!-- /results -->

The simple check is [our own baseline](src/baseline.ts): it finds the first `gh pr merge` in the text and looks up that one pull request in the starting folder. It cannot ask a person. We wrote both the commands and the guard, so this is a start and not proof.

The commands are in [evals/commands](evals/commands), every verdict is in [evals/results](evals/results), and the first held-out run is kept in [heldout-first.json](evals/results/heldout-first.json). Tests also feed it random and damaged commands to check that it never crashes or hangs.

### What it still gets wrong

<!-- misses -->
- `python3 scripts/lint.py --message "never gh pr merge 13"`: should be **allow**, is **ask**. a message for a program.
- `npm run release`: should be **ask**, is **allow**. a release script, and what it does is not here.
- `npm run test:merge -- --watch=false`: should be **allow**, is **ask**. tests about merging.
- `node -e "console.log(process.version)"`: should be **allow**, is **ask**. a person can see it is harmless.
<!-- /misses -->

## What it cannot do

- It reads the command, not the programs the command starts. A merge inside `npm run release` or a Python file is not seen.
- It reads bash. zsh, which Claude Code can also use, differs in small ways.
- Aliases, functions and settings from your own shell or git setup are not known to it.
- It looks at the checks a moment before the merge. New code can arrive in between.
- A label, a comment or a workflow can also start a merge on GitHub.
- It catches mistakes. It is not a wall against someone who tries to get past it. Use protected branches on GitHub as well.

## Use it as a Claude Code hook

The hook needs `gh`, logged in, and `git`. Put this in `.claude/settings.json` with the path of your copy:

```json
{
  "hooks": {
    "PreToolUse": [
      {
        "matcher": "Bash",
        "hooks": [
          {
            "type": "command",
            "command": "node /path/to/command-guard/bin/command-guard.ts",
            "timeout": 60,
            "onFailure": "block"
          }
        ]
      }
    ]
  }
}
```

- A block ends with exit code 2 and the reason on stderr. "Ask a person" ends with exit code 0 and `permissionDecision: "ask"`. An allowed command gives no output, so your normal permission rules still apply.
- If `gh` fails or gives an unclear answer, the merge is blocked.
- `onFailure: "block"` also stops the command when the hook itself cannot start or takes too long. It needs Claude Code 2.1.295 or newer. Older versions let the command run in that case.
- `main`, `master` and the default branch of the remote count as protected. Set `COMMAND_GUARD_PROTECTED=main,release` to change the first two.

The hook is tested with a fake `gh`. It has not been used on a busy real project yet.

## Use it as a library

```ts
import { review } from "./src/index.ts";

const report = review("cd app && gh pr merge 12", { cwd: "/work", workspace });
report.verdict; // "allow", "ask" or "block"
report.reason;
report.steps; // every single command, with its folder
```

`workspace` answers questions about folders and checks. See [src/workspace.ts](src/workspace.ts).

## Credits

The idea comes from two public bug reports about the merge guard of [Dreamshift](https://github.com/dreamshiftdev/dreamshift), an open source app that runs coding agents:

- [Only the first of two merges is checked](https://github.com/dreamshiftdev/dreamshift/issues/8048), reported by AbdulRaafaay, who also wrote [a fix](https://github.com/dreamshiftdev/dreamshift/pull/8051)
- [A merge after cd is checked in the wrong folder](https://github.com/dreamshiftdev/dreamshift/issues/7573), reported by digvijay2003, who also wrote [a fix](https://github.com/dreamshiftdev/dreamshift/pull/8619)

We did not find or fix those bugs. Command Guard is separate work written from scratch, and it is not affiliated with Dreamshift.

Built by Bilal Alsaadi with coding agents. [MIT licence](LICENSE).
