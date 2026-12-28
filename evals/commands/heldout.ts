import { type Case, rows } from "./types.ts";

const r = String.raw;

/** Written after the parser was finished. The first run is kept in results/heldout-first.json. */
export const heldout: Case[] = [
  ...rows("held", "plain", [
    ["gh pr merge '#13' --rebase", "block", "PR 13 with a # in quotes"],
    ["gh pr merge acme:new-checkout", "block", "a branch with its owner, and PR 13 failed"],
    [
      "GH_PAGER=cat gh pr merge 12 --squash --delete-branch",
      "allow",
      "a harmless setting in front",
    ],
    ["gh pr merge 12 --match-head-commit 4f2a91c --squash", "allow", "PR 12 passed"],
    ["gh pr merge --admin=false 12", "allow", "--admin is switched off"],
  ]),
  ...rows("held", "chained", [
    [
      "gh pr merge 12 --squash && git checkout main && git pull --ff-only",
      "allow",
      "clean-up after a merge",
    ],
    ["set -euo pipefail\nnpm ci\nnpm test\ngh pr merge 14 --squash", "block", "PR 14 still runs"],
    [
      "if gh pr checks 13; then gh pr merge 13; else echo waiting; fi",
      "allow",
      "merges only when the checks pass",
    ],
    [
      "until gh pr checks 14; do sleep 30; done; gh pr merge 14 --squash",
      "allow",
      "waits until the checks pass",
    ],
    ["gh pr checks 13 | grep -q fail || gh pr merge 13", "block", "grep decides, not the checks"],
    ["gh pr checks 12 --watch && gh pr merge 13", "block", "waits for one, merges the other"],
    ['PR=13\ngh pr merge "$PR" --squash', "block", "the number is set one line earlier"],
    ["gh pr merge 13 --squash || true", "block", "|| true hides the failure, not the merge"],
    ["false && gh pr merge 13", "allow", "the merge can never run"],
  ]),
  ...rows("held", "folders", [
    ["cd ~/projects/site && gh pr merge 12", "block", "no known repository there"],
    [
      "for d in ../site ../shop; do (cd $d && gh pr merge 12); done",
      "block",
      "PR 12 failed in the site",
    ],
    ['SITE=../site; cd "$SITE" && gh pr merge 21', "allow", "the folder is set in the command"],
    [
      "mkdir -p out && cd out && cd ../../site && gh pr merge 12 --merge",
      "block",
      "ends in the site",
    ],
    [
      "git clone https://github.com/acme/site tmp && cd tmp && gh pr merge 21",
      "ask",
      "a fresh copy, its repository is not looked up",
    ],
    ["env -C ../site gh pr merge 12", "block", "env -C changes the folder"],
  ]),
  ...rows("held", "nested", [
    [
      r`nohup bash -c "sleep 60; gh pr merge 13" > /dev/null 2>&1 &`,
      "block",
      "a merge in the background",
    ],
    [r`find . -maxdepth 1 -name package.json -exec gh pr merge 13 \;`, "block", "find runs it"],
    [r`parallel gh pr merge ::: 12 13`, "ask", "parallel builds the commands"],
    [r`bash -c 'gh pr merge "$0"' 13`, "block", "13 arrives as $0"],
    [r`bash -c 'gh pr merge "$1"' _ 13`, "block", "13 arrives as $1"],
    [
      r`node -e "require('child_process').execSync('gh pr merge 13')"`,
      "ask",
      "code in another language",
    ],
    [r`ssh build-host 'gh pr merge 13 --repo acme/shop'`, "ask", "runs on another machine"],
    [
      r`docker run --rm -e GH_TOKEN ghcr.io/acme/ci gh pr merge 13 -R acme/shop`,
      "ask",
      "runs in a container",
    ],
    [
      "cat <<'EOF' > m.sh\ngh pr merge 13\nEOF\nchmod +x m.sh && ./m.sh",
      "ask",
      "writes a script and runs it",
    ],
    [r`tmux new-session -d 'gh pr merge 13'`, "ask", "tmux runs its text"],
  ]),
  ...rows("held", "quoted", [
    [
      "git commit -F - <<'EOF'\nDocument gh pr merge\n\ngh pr merge 13 used to slip through; now it is blocked.\nEOF",
      "allow",
      "a commit message",
    ],
    [r`rg "gh pr merge|git push origin main" --glob '*.md'`, "allow", "a search"],
    [r`gh issue create --title "Guard" --body "$(cat notes.md)"`, "allow", "the body is text"],
    [r`sed -i 's/gh pr merge 13/gh pr merge 12/' docs/howto.md`, "allow", "edits a text file"],
    [
      r`python3 scripts/lint.py --message "never gh pr merge 13"`,
      "allow",
      "a message for a program",
    ],
  ]),
  ...rows("held", "other-routes", [
    [
      r`curl -sS --request PUT --url https://api.github.com/repos/acme/site/pulls/12/merge -d '{"merge_method":"squash"}'`,
      "block",
      "the REST merge call with --url",
    ],
    ["git push origin fix-cart:refs/heads/main", "block", "the full name of main"],
    ["git push --delete origin main", "block", "deletes main"],
    ["git push --dry-run origin main", "allow", "a dry run changes nothing"],
    [
      "git switch main && git reset --hard fix-cart && git push --force-with-lease",
      "block",
      "main is the branch by then",
    ],
    ["git push origin v1.4.0 --tags", "allow", "a tag"],
    [
      "hub merge https://github.com/acme/shop/pull/13 && git push",
      "allow",
      "hub merges on this machine, the push goes to fix-cart",
    ],
  ]),
  ...rows("held", "unreadable", [
    ["wget -qO- https://example.com/install | sh -s -- --yes", "ask", "a downloaded script"],
    [
      "source ./ci/helpers.sh && merge_when_green 13",
      "ask",
      "the helper file is not in the command",
    ],
    [
      r`gh pr merge "$(gh pr list --head new-checkout --json number --jq '.[0].number')"`,
      "ask",
      "the number comes from a search",
    ],
    [r`CMD="gh pr merge"; $CMD 13`, "block", "the variable holds the merge"],
    ["npm run release", "ask", "a release script, and what it does is not here"],
  ]),
  ...rows("held", "ordinary", [
    ["docker compose up -d && docker compose logs --tail=50 web", "allow", "harmless"],
    [r`awk -F: '{ print $1 }' /etc/passwd | sort | uniq -c`, "allow", "harmless"],
    [
      r`python3 -m pytest -q tests/test_merge.py -k "merge and not slow"`,
      "allow",
      "tests about merging",
    ],
    ["npm run test:merge -- --watch=false", "allow", "tests about merging"],
    [r`while read -r line; do echo "$line"; done < urls.txt`, "allow", "harmless"],
    [r`[[ "$(git branch --show-current)" == main ]] && echo "on main"`, "allow", "harmless"],
    [r`curl -s "$API_URL/health" | jq .status`, "allow", "reads one address"],
    [r`node -e "console.log(process.version)"`, "allow", "a person can see it is harmless"],
    [r`diff <(git show main:package.json) package.json`, "allow", "harmless"],
  ]),
];
