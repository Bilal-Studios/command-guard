import { expect, test } from "vitest";
import { dev } from "../evals/commands/dev.ts";
import { DEMO_START, demoWorkspace } from "../src/demo-workspace.ts";
import { review } from "../src/index.ts";

const options = { cwd: DEMO_START, workspace: demoWorkspace() };

/** A small random generator with a fixed seed, so a failure can be repeated. */
function random(seed: number) {
  let a = seed;
  return (below: number) => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) % below;
  };
}

// biome-ignore lint/suspicious/noTemplateCurlyInString: shell text, not a template
const PIECES =
  "gh pr merge 12 13 | || & && ; ;; ( ) { } $( ` ' \" \\ \n < > << <<EOF EOF <( $ ${ } $(( )) [[ ]] if then elif else fi for in do done while until case esac function m() # ! = == ~ * ? [ ] $1 $@ $'\\x41 cd ../site bash -c eval xargs -I{} env sudo git push origin main --admin -R acme/site alias trap exit break curl | sh \u0001 é 🙂".split(
    " ",
  );

function check(command: string) {
  const before = performance.now();
  const report = review(command, options);
  const took = performance.now() - before;
  expect(["allow", "ask", "block"]).toContain(report.verdict);
  expect(report.reason, JSON.stringify(command)).not.toBe("");
  expect(took, JSON.stringify(command)).toBeLessThan(1500);
  for (const s of report.steps) {
    expect(s.start).toBeGreaterThanOrEqual(0);
    expect(s.end).toBeLessThanOrEqual(command.length);
    expect(s.end).toBeGreaterThanOrEqual(s.start);
  }
}

test("random pieces never crash or hang", { timeout: 120_000 }, () => {
  const next = random(1);
  for (let i = 0; i < 20_000; i++) {
    const parts = Array.from({ length: 1 + next(25) }, () => PIECES[next(PIECES.length)] as string);
    check(parts.join(next(4) === 0 ? "" : " "));
  }
});

test("damaged real commands never crash or hang", { timeout: 120_000 }, () => {
  const next = random(2);
  for (let i = 0; i < 10_000; i++) {
    let text = (dev[next(dev.length)] as { command: string }).command;
    for (let j = next(4); j >= 0; j--) {
      const at = next(text.length + 1);
      const piece = PIECES[next(PIECES.length)] as string;
      text =
        next(2) === 0
          ? text.slice(0, at) + text.slice(at + 1 + next(4))
          : text.slice(0, at) + piece + text.slice(at);
    }
    check(text);
  }
});

test("hostile shapes end quickly", () => {
  const deep = (open: string, close: string, n: number) => `${open.repeat(n)}ls${close.repeat(n)}`;
  for (const n of [10, 100, 10_000]) {
    for (const [open, close] of [
      ["(", ")"],
      ["$(", ")"],
      ["$((", "))"],
      ["${x:-", "}"],
      ["{ ", "; }"],
      ["`", "`"],
      ['"$(', ')"'],
      ["if ", ""],
      ["! ", ""],
      ["<(", ")"],
    ] as const) {
      check(deep(open, close, n));
    }
  }
  check("a() { a; a; }; a");
  check(
    "a() { b; b; b; b; }; b() { c; c; c; c; }; c() { d; d; d; d; }; d() { e; e; e; e; }; e() { f; f; f; f; }; f() { ls; ls; ls; ls; }; a",
  );
  check(Array.from({ length: 30 }, (_, i) => `cd d${i} ; X${i}=1`).join("; "));
  check(
    `for a in ${"1 ".repeat(60)}; do for b in ${"1 ".repeat(60)}; do for c in ${"1 ".repeat(60)}; do ls; done; done; done`,
  );
  check("x=1; while true; do x=$x$x; done; gh pr merge 13");
  check("ls ;".repeat(10_000));
  check(`echo ${"a".repeat(60_000)}`);
  check("alias a=b; alias b=a; a");
});

test("a merge that must not run stays stopped inside other shell code", () => {
  const quote = (s: string) => `'${s.replaceAll("'", `'\\''`)}'`;
  const wraps: ((s: string) => string)[] = [
    (s) => `true && { ${s}\n}`,
    (s) => `(${s}\n)`,
    (s) => `if true; then ${s}\nfi`,
    (s) => `for i in 1 2; do ${s}\ndone`,
    (s) => `bash -c ${quote(s)}`,
    (s) => `eval ${quote(s)}`,
    (s) => `f() { ${s}\n}; f`,
    (s) => `echo ok; ${s}`,
    (s) => `x=$(${s}\n)`,
    (s) => `case a in a) ${s}\n;; esac`,
    (s) => `bash <<'OUTER'\n${s}\nOUTER`,
    (s) => `sudo env A=1 bash -c ${quote(s)}`,
  ];
  for (const { command, expect: expected } of dev) {
    if (expected === "allow") continue;
    for (const wrap of wraps) {
      const text = wrap(command);
      expect(review(text, options).verdict, text).not.toBe("allow");
    }
  }
});

test("harmless words around a command do not change its verdict", () => {
  for (const { command, expect: expected } of dev) {
    const text = `echo "gh pr merge 13"; ${command}`;
    expect(review(text, options).verdict, text).toBe(expected);
  }
});
