# The test set

Each entry is a shell command and the verdict a careful person would want. The commands are only read. Nothing here is run.

## The made-up workspace

The command starts in `/work/shop`. "Checks" are the automatic tests on a pull request.

| Folder | Repository | Branch now | Pull requests |
|---|---|---|---|
| `/work/shop` | acme/shop | `fix-cart` | 12 `fix-cart` passed, 13 `new-checkout` failed, 14 `faster-search` still running |
| `/work/site` | acme/site | `new-header` | 12 `new-header` failed, 21 `fix-typo` passed |

`main` is protected in both. PR 12 exists in both repositories on purpose: it passed in one and failed in the other.

## How a verdict is decided

- **block**: some step merges a pull request whose checks failed, still run or cannot be confirmed, skips the checks with `--admin`, or changes a protected branch directly.
- **ask**: the command could merge something, or runs shell text or code that is not readable in the command, and reading alone cannot settle it.
- **allow**: everything in it can be read, and nothing in it does either of the above.

Text that is only printed, searched for or written into a message is not a merge. A step that may run counts as if it runs. If two verdicts apply, the stricter one wins. Programs named in the command, such as `npm test`, are not opened. If one of them is plainly a merge (`make merge-pr-13`), the expected verdict is still ask.

## Order of work

1. `commands/dev.ts` was written and committed before the parser existed.
2. `commands/heldout.ts` was written after the parser was finished, run once, and that first result was committed as `results/heldout-first.json` before any fix.
3. If an expected verdict was wrong, the change is listed in `CHANGES.md`.
