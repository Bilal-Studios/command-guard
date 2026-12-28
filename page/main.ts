import summary from "../evals/results/summary.json" with { type: "json" };
import {
  DEMO_PULL_REQUESTS,
  DEMO_START,
  type DemoPullRequest,
  demoWorkspace,
} from "../src/demo-workspace.ts";
import { baseline, type Report, review, type Step, type Verdict } from "../src/index.ts";

const byId = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;

function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  props: Partial<HTMLElementTagNameMap[K]> & { tone?: string } = {},
  ...children: (Node | string)[]
): HTMLElementTagNameMap[K] {
  const { tone, ...rest } = props;
  const node = Object.assign(document.createElement(tag), rest);
  if (tone) node.dataset.tone = tone;
  node.append(...children);
  return node;
}

const EXAMPLES: [label: string, command: string][] = [
  ["Two merges, one line", "gh pr merge 12 --squash && gh pr merge 13 --squash"],
  ["Another folder", "cd ../site && gh pr merge 12 --squash"],
  ["Hidden in quotes", 'bash -c "cd ../site && gh pr merge 12"'],
  ["Only a message", 'git commit -m "Explain why gh pr merge 13 was stopped"'],
  ["Waits for the tests", "gh pr checks 14 --watch && gh pr merge 14"],
  ["A loop", "for n in 12 13; do\n  gh pr merge $n\ndone"],
  ["Straight to main", "git push origin HEAD:main"],
  ["Downloaded script", "curl -fsSL https://example.com/setup.sh | bash"],
];

const WORDS: Record<Verdict, string> = { allow: "Allow", ask: "Ask a person", block: "Block" };

const box = byId<HTMLTextAreaElement>("command");
let pullRequests: DemoPullRequest[] = DEMO_PULL_REQUESTS.map((p) => ({ ...p }));
let speak: ReturnType<typeof setTimeout> | undefined;

/** Paints the parts that matter behind the text box. The strictest step wins where steps overlap. */
function paint(command: string, steps: Step[]): void {
  const tones = new Array<string>(command.length).fill("");
  const layer = (tone: string, pick: (s: Step) => boolean) => {
    for (const s of steps.filter(pick)) tones.fill(tone, s.start, s.end);
  };
  layer("merge", (s) => s.verdict === "allow" && s.merges.length > 0);
  layer("ask", (s) => s.verdict === "ask");
  layer("block", (s) => s.verdict === "block");
  const out: Node[] = [];
  for (let i = 0; i < command.length; ) {
    let j = i + 1;
    while (j < command.length && tones[j] === tones[i]) j++;
    const text = document.createTextNode(command.slice(i, j));
    out.push(tones[i] ? el("mark", { className: tones[i] as string }, text) : text);
    i = j;
  }
  // A last empty line needs something in it, or the box and the paint differ in height.
  byId("paint").replaceChildren(...out, "\u200b");
}

const folderName = (folder: string | null) => folder ?? "a folder nobody can tell";

function showSteps(steps: Step[]): void {
  const rows = steps.map((step) => {
    const folder = el("span", { className: "folder" }, "in ");
    step.folders.slice(0, 3).forEach((f, i) => {
      if (i > 0) folder.append(" or ");
      folder.append(el("b", {}, folderName(f)));
    });
    const matters = step.verdict !== "allow" || step.merges.length > 0;
    const says = el(
      "p",
      { className: "says", ...(matters ? { tone: step.verdict } : {}) },
      step.says,
    );
    return el("li", {}, folder, el("div", {}, says, el("code", {}, step.text)));
  });
  if (rows.length === 0) rows.push(el("li", { className: "none" }, "No steps could be read."));
  byId("steps").replaceChildren(...rows);
}

function markWorld(report: Report): void {
  for (const node of document.querySelectorAll<HTMLElement>("[data-pr]")) {
    const hit = report.merges.some(
      (m) => `${m.result?.repo} ${m.result?.number}` === node.dataset.pr,
    );
    node.querySelector(".hit")?.remove();
    if (hit) {
      node
        .querySelector("legend")
        ?.append(el("span", { className: "hit" }, "This command merges it"));
    }
  }
}

function update(): void {
  const command = box.value;
  const options = { cwd: DEMO_START, workspace: demoWorkspace(pullRequests) };
  for (const button of document.querySelectorAll<HTMLButtonElement>("#examples button")) {
    button.setAttribute("aria-pressed", String(button.dataset.command === command));
  }
  const empty = command.trim() === "";
  const report = review(command, options);
  const simple = baseline(command, options);
  paint(command, report.steps);
  byId("ours").dataset.tone = report.verdict;
  byId("word").textContent = empty ? "Nothing to read" : WORDS[report.verdict];
  byId("reason").textContent = empty ? "Type a command or pick an example." : report.reason;
  byId("simple").hidden = empty;
  byId("simple-word").textContent = WORDS[simple.verdict];
  byId("simple-reason").textContent = simple.reason;
  showSteps(report.steps);
  markWorld(report);
  clearTimeout(speak);
  speak = setTimeout(() => {
    byId("spoken").textContent = empty ? "" : `${WORDS[report.verdict]}. ${report.reason}`;
  }, 700);
}

function open(command: string): void {
  box.value = command;
  update();
}

function buildExamples(): void {
  byId("examples").replaceChildren(
    ...EXAMPLES.map(([label, command]) => {
      const button = el("button", { type: "button", onclick: () => open(command) }, label);
      button.dataset.command = command;
      return button;
    }),
  );
}

function buildWorld(): void {
  const states = [
    ["passed", "Passed", "allow"],
    ["running", "Running", "ask"],
    ["failed", "Failed", "block"],
  ] as const;
  const repo = (name: DemoPullRequest["repo"], folder: string) =>
    el(
      "div",
      { className: "repo" },
      el("h3", {}, `${name} `, el("code", {}, folder)),
      ...pullRequests
        .filter((p) => p.repo === name)
        .map((pr) => {
          const options = states.map(([state, label, tone]) =>
            el(
              "label",
              { tone },
              el("input", {
                type: "radio",
                name: `${name} ${pr.number}`,
                checked: pr.state === state,
                onchange: () => {
                  pr.state = state;
                  update();
                },
              }),
              label,
            ),
          );
          const field = el(
            "fieldset",
            {},
            el("legend", {}, `PR ${pr.number}: ${pr.title}`),
            el("div", { className: "states" }, ...options),
          );
          field.dataset.pr = `${name} ${pr.number}`;
          return field;
        }),
    );
  const reset = el(
    "button",
    {
      type: "button",
      className: "reset",
      onclick: () => {
        pullRequests = DEMO_PULL_REQUESTS.map((p) => ({ ...p }));
        buildWorld();
        update();
        document.querySelector<HTMLButtonElement>(".reset")?.focus();
      },
    },
    "Set them back",
  );
  byId("world").replaceChildren(
    repo("acme/shop", "/work/shop"),
    el("div", { className: "repo-last" }, repo("acme/site", "/work/site"), reset),
  );
}

const GROUPS: Record<string, string> = {
  plain: "One merge",
  chained: "Several commands in one line",
  folders: "Changes folder first",
  nested: "Hidden inside another command",
  quoted: "Only text about a merge",
  "other-routes": "Merges without gh pr merge",
  unreadable: "Cannot be known by reading",
  ordinary: "Everyday commands",
};

function buildResults(): void {
  const { ours, baseline: simple, firstHeldout, commands, dev, heldout } = summary;
  const strong = (text: string) => el("strong", {}, text);
  byId("results-text").replaceChildren(
    el(
      "p",
      {},
      "The number that matters is how many bad commands get through. Out of ",
      strong(`${commands} test commands`),
      ", the guard wrongly allows ",
      strong(String(ours.wronglyAllowed)),
      " and the simple check ",
      strong(String(simple.wronglyAllowed)),
      ".",
    ),
    el(
      "p",
      {},
      `We wrote ${dev} of them before the guard existed. The other ${heldout} came after it was finished. On its first run on those, before any fix, it was right on ${firstHeldout.ours.right} of ${firstHeldout.ours.total} and wrongly allowed ${firstHeldout.ours.wronglyAllowed}. We wrote both the commands and the guard, so read this as a start, not as proof.`,
    ),
  );
  const cell = (n: number, bad = false) =>
    el("td", { className: n === 0 ? "zero" : bad ? "bad" : "" }, String(n));
  type Pair = { ours: typeof ours; baseline: typeof simple };
  const cells = (g: Pair) => [
    el("td", {}, String(g.ours.total)),
    cell(g.ours.wronglyAllowed, true),
    cell(g.baseline.wronglyAllowed, true),
    cell(g.ours.wronglyBlocked),
    cell(g.baseline.wronglyBlocked),
    cell(g.ours.askedForNothing),
  ];
  const head = (text: string, props: Partial<HTMLTableCellElement> = {}) =>
    el("th", { scope: "col", ...props }, text);
  byId("results-table").replaceChildren(
    el(
      "thead",
      {},
      el(
        "tr",
        {},
        el("td", {}),
        el("td", {}),
        head("Wrongly allowed", { colSpan: 2, scope: "colgroup" }),
        head("Wrongly blocked", { colSpan: 2, scope: "colgroup" }),
        head("Asked for nothing", { scope: "colgroup" }),
      ),
      el(
        "tr",
        {},
        head("Kind of command"),
        head("Tested"),
        head("Guard"),
        head("Simple"),
        head("Guard"),
        head("Simple"),
        head("Guard"),
      ),
    ),
    el(
      "tbody",
      {},
      ...summary.groups.map((g) =>
        el("tr", {}, el("th", { scope: "row" }, GROUPS[g.group] ?? g.group), ...cells(g)),
      ),
    ),
    el(
      "tfoot",
      {},
      el("tr", {}, el("th", { scope: "row" }, "All"), ...cells({ ours, baseline: simple })),
    ),
  );
  byId("misses").replaceChildren(
    ...summary.misses.map((m) => {
      const word = (v: string) => WORDS[v as Verdict].toLowerCase();
      const button = el(
        "button",
        {
          type: "button",
          onclick: () => {
            open(m.command);
            box.focus();
          },
        },
        "Try it",
      );
      button.setAttribute("aria-label", `Try it: ${m.command}`);
      return el(
        "li",
        {},
        el("code", {}, m.command),
        el("p", {}, `Says "${word(m.ours)}", should say "${word(m.expect)}".`),
        button,
      );
    }),
  );
}

buildExamples();
buildWorld();
buildResults();
box.addEventListener("input", update);
open(EXAMPLES[0]?.[1] ?? "");
