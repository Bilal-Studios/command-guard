import {
  type Assignment,
  type Node,
  ParseError,
  type Part,
  type Redirect,
  type Script,
  type Span,
  type Word,
} from "./syntax.ts";

const MAX_LENGTH = 50_000;
const MAX_DEPTH = 40;
const META = new Set([" ", "\t", "\r", "\n", ";", "&", "|", "(", ")", "<", ">"]);
const CLOSERS = new Set(["then", "elif", "else", "fi", "do", "done", "esac", "}"]);
const NAME = /^[A-Za-z_][A-Za-z0-9_]*/;

/** Reads shell text into a tree. Throws ParseError when the text cannot be read with certainty. */
export function parse(source: string): Script {
  if (source.length > MAX_LENGTH) throw new ParseError("the command is too long to read", 0);
  if (source.includes("\0")) throw new ParseError("the command holds a zero byte", 0);
  return new Parser(source, 0).whole();
}

class Parser {
  readonly src: string;
  readonly depth: number;
  pos = 0;
  private heredocs: { redirect: Redirect; delimiter: string; strip: boolean; literal: boolean }[] =
    [];

  constructor(src: string, depth: number) {
    this.src = src;
    this.depth = depth;
    if (depth > MAX_DEPTH) throw new ParseError("the command is nested too deeply", 0);
  }

  whole(): Script {
    const script = this.script();
    if (this.pos < this.src.length) {
      throw new ParseError(`"${this.src[this.pos]}" stands where a command should be`, this.pos);
    }
    if (this.heredocs.length > 0) throw new ParseError("a heredoc has no text", this.pos);
    return script;
  }

  // Lists -------------------------------------------------------------------------------------

  /** Reads commands up to a closing word, a `)`, a `;;` or the end. */
  script(): Script {
    const items: Script["items"] = [];
    for (;;) {
      this.blank(true);
      if (this.atListEnd()) return { items };
      const node = this.andOr();
      this.blank(false);
      const c = this.src[this.pos];
      let background = false;
      if (c === ";" && this.src[this.pos + 1] !== ";" && this.src[this.pos + 1] !== "&") {
        this.pos++;
      } else if (c === "&") {
        this.pos++;
        background = true;
      } else if (c !== "\n" && !this.atListEnd()) {
        throw new ParseError(`"${c}" stands where the command should end`, this.pos);
      }
      items.push({ node, background });
    }
  }

  private atListEnd(): boolean {
    const c = this.src[this.pos];
    if (c === undefined || c === ")") return true;
    if (c === ";") return true;
    const word = this.peekWord();
    return word !== null && CLOSERS.has(word);
  }

  private andOr(): Node {
    let left = this.pipeline();
    for (;;) {
      this.blank(false);
      const op = this.src.slice(this.pos, this.pos + 2);
      if (op !== "&&" && op !== "||") return left;
      this.pos += 2;
      this.blank(true);
      const right = this.pipeline();
      left = {
        type: op === "&&" ? "and" : "or",
        left,
        right,
        start: left.start,
        end: right.end,
      };
    }
  }

  private pipeline(): Node {
    const start = this.pos;
    let negated = false;
    for (;;) {
      const word = this.peekWord();
      if (word === "!") {
        negated = !negated;
        this.pos++;
        this.blank(false);
      } else if (word === "time") {
        this.pos += 4;
        this.blank(false);
        if (this.peekWord() === "-p") {
          this.pos += 2;
          this.blank(false);
        }
      } else break;
    }
    const items = [this.command()];
    for (;;) {
      this.blank(false);
      if (this.src[this.pos] !== "|" || this.src[this.pos + 1] === "|") break;
      this.pos += this.src[this.pos + 1] === "&" ? 2 : 1;
      this.blank(true);
      items.push(this.command());
    }
    const [first] = items;
    if (items.length === 1 && !negated && first) return first;
    return { type: "pipe", items, negated, start, end: items.at(-1)?.end ?? this.pos };
  }

  // Commands ----------------------------------------------------------------------------------

  private command(): Node {
    const start = this.pos;
    const c = this.src[this.pos];
    if (c === "(") {
      if (this.src[this.pos + 1] === "(") return this.arithCommand(start);
      this.pos++;
      const body = this.inner(() => this.script());
      this.expect(")");
      const redirects = this.redirects();
      return { type: "subshell", body, redirects, start, end: this.pos };
    }
    switch (this.peekWord()) {
      case "{": {
        this.pos++;
        const body = this.inner(() => this.script());
        this.keyword("}");
        const redirects = this.redirects();
        return { type: "group", body, redirects, start, end: this.pos };
      }
      case "if":
        return this.ifCommand(start);
      case "while":
      case "until": {
        const until = this.src.startsWith("until", this.pos);
        this.pos += 5;
        const test = this.inner(() => this.script());
        const body = this.doBlock();
        const redirects = this.redirects();
        return { type: "loop", until, test, body, redirects, start, end: this.pos };
      }
      case "for":
      case "select":
        return this.forCommand(start);
      case "case":
        return this.caseCommand(start);
      case "function": {
        this.pos += 8;
        this.blank(false);
        const name = this.peekWord();
        if (!name) throw new ParseError("a function has no name", this.pos);
        this.pos += name.length;
        this.blank(false);
        if (this.src[this.pos] === "(") this.parens();
        return this.functionBody(name, start);
      }
      case "[[":
        return this.doubleBracket(start);
      case "coproc":
        throw new ParseError('"coproc" is not supported', this.pos);
    }
    const fn = /^([^\s;&|()<>"'`$\\=#]+)[ \t]*\([ \t]*\)/.exec(
      this.src.slice(this.pos, this.pos + 300),
    );
    if (fn?.[1]) {
      this.pos += fn[0].length;
      return this.functionBody(fn[1], start);
    }
    return this.simple(start);
  }

  private functionBody(name: string, start: number): Node {
    this.blank(true);
    const body = this.inner(() => this.command());
    return { type: "function", name, body, start, end: this.pos };
  }

  private parens(): void {
    this.expect("(");
    this.blank(false);
    this.expect(")");
  }

  private ifCommand(start: number): Node {
    const branches: { test: Script; body: Script }[] = [];
    let otherwise: Script | null = null;
    this.pos += 2;
    for (;;) {
      const test = this.inner(() => this.script());
      this.keyword("then");
      branches.push({ test, body: this.inner(() => this.script()) });
      const next = this.peekWord();
      if (next === "elif") {
        this.pos += 4;
        continue;
      }
      if (next === "else") {
        this.pos += 4;
        otherwise = this.inner(() => this.script());
      }
      this.keyword("fi");
      const redirects = this.redirects();
      return { type: "if", branches, otherwise, redirects, start, end: this.pos };
    }
  }

  private forCommand(start: number): Node {
    this.pos += this.src.startsWith("for", this.pos) ? 3 : 6;
    this.blank(false);
    let name = "";
    let words: Word[] | null = null;
    if (this.src.startsWith("((", this.pos)) {
      this.arithBody();
    } else {
      name = NAME.exec(this.src.slice(this.pos, this.pos + 200))?.[0] ?? "";
      if (!name) throw new ParseError("a loop has no variable name", this.pos);
      this.pos += name.length;
      this.blank(true);
      if (this.peekWord() === "in") {
        this.pos += 2;
        words = [];
        for (;;) {
          this.blank(false);
          const c = this.src[this.pos];
          if (c === undefined || c === ";" || c === "\n") break;
          words.push(this.word());
        }
      }
    }
    this.blank(false);
    if (this.src[this.pos] === ";") this.pos++;
    const body = this.peekAfterBlank() === "{" ? this.braceBlock() : this.doBlock();
    const redirects = this.redirects();
    return { type: "for", name, words, body, redirects, start, end: this.pos };
  }

  private caseCommand(start: number): Node {
    this.pos += 4;
    this.blank(false);
    const subject = this.word();
    this.blank(true);
    this.keyword("in");
    const arms: { patterns: Word[]; body: Script }[] = [];
    for (;;) {
      this.blank(true);
      if (this.peekWord() === "esac") break;
      if (this.src[this.pos] === "(") this.pos++;
      const patterns: Word[] = [];
      for (;;) {
        this.blank(false);
        patterns.push(this.word());
        this.blank(false);
        if (this.src[this.pos] !== "|") break;
        this.pos++;
      }
      this.expect(")");
      arms.push({ patterns, body: this.inner(() => this.script()) });
      const end = /^;(?:;&|;|&)/.exec(this.src.slice(this.pos, this.pos + 3));
      if (end) this.pos += end[0].length;
      else if (this.peekWord() !== "esac") {
        throw new ParseError("a case branch does not end", this.pos);
      }
    }
    this.keyword("esac");
    const redirects = this.redirects();
    return { type: "case", subject, arms, redirects, start, end: this.pos };
  }

  private doBlock(): Script {
    this.blank(true);
    this.keyword("do");
    const body = this.inner(() => this.script());
    this.keyword("done");
    return body;
  }

  private braceBlock(): Script {
    this.blank(true);
    this.keyword("{");
    const body = this.inner(() => this.script());
    this.keyword("}");
    return body;
  }

  private arithCommand(start: number): Node {
    const scripts = this.arithBody();
    return { type: "test", scripts, start, end: this.pos };
  }

  /** Reads `(( … ))`. A `((` that is really two subshells is refused, not guessed. */
  private arithBody(): Script[] {
    this.pos += 2;
    const scripts = this.rawUntilParens(2);
    return scripts;
  }

  /** Skips arithmetic up to the closing parentheses and collects the substitutions inside. */
  private rawUntilParens(close: 1 | 2): Script[] {
    const scripts: Script[] = [];
    let open = 0;
    for (;;) {
      const c = this.src[this.pos];
      if (c === undefined) throw new ParseError("a parenthesis is never closed", this.pos);
      if (c === "$" || c === "`") {
        this.collect(this.dollarOrTick(true), scripts);
      } else if (c === '"') {
        const parts: Part[] = [];
        this.doubleQuoted(parts);
        for (const p of parts) this.collect(p, scripts);
      } else if (c === "\\") {
        this.pos += 2;
      } else if (c === "(") {
        open++;
        this.pos++;
      } else if (c === ")") {
        if (open > 0) {
          open--;
          this.pos++;
        } else if (close === 1) {
          this.pos++;
          return scripts;
        } else if (this.src[this.pos + 1] === ")") {
          this.pos += 2;
          return scripts;
        } else {
          throw new ParseError("this could be arithmetic or a subshell", this.pos);
        }
      } else if (c === ";" || c === "\n" || c === "'" || c === "#") {
        // A counting loop has semicolons. Anything else here means it is not plain arithmetic.
        if (c !== ";" && c !== "\n")
          throw new ParseError("arithmetic that cannot be read", this.pos);
        this.pos++;
      } else {
        this.pos++;
      }
    }
  }

  private doubleBracket(start: number): Node {
    this.pos += 2;
    const scripts: Script[] = [];
    for (;;) {
      this.blank(true);
      const c = this.src[this.pos];
      if (c === undefined) throw new ParseError('"[[" is never closed', this.pos);
      if (this.peekWord() === "]]") {
        this.pos += 2;
        return { type: "test", scripts, start, end: this.pos };
      }
      if ("()<>&|;".includes(c)) {
        if ((c === "<" || c === ">") && this.src[this.pos + 1] === "(") {
          this.collect(this.processSubstitution(), scripts);
        } else {
          this.pos++;
        }
        continue;
      }
      for (const part of this.word().parts) this.collect(part, scripts);
    }
  }

  private simple(start: number): Node {
    const assigns: Assignment[] = [];
    const words: Word[] = [];
    const redirects: Redirect[] = [];
    let end = this.pos;
    for (;;) {
      this.blank(false);
      const c = this.src[this.pos];
      if (c === undefined || c === "\n" || c === ";" || c === "&" || c === "|" || c === ")") {
        if (c === "&" && this.src[this.pos + 1] === ">") {
          redirects.push(this.redirect());
          end = this.pos;
          continue;
        }
        break;
      }
      if (this.atRedirect()) {
        redirects.push(this.redirect());
        end = this.pos;
        continue;
      }
      if (c === "(") throw new ParseError('"(" stands in the middle of a command', this.pos);
      if (words.length === 0) {
        const assign = this.assignment();
        if (assign) {
          assigns.push(assign);
          end = this.pos;
          continue;
        }
      }
      words.push(this.word());
      end = this.pos;
    }
    if (assigns.length + words.length + redirects.length === 0) {
      throw new ParseError("a command is missing", this.pos);
    }
    return { type: "simple", assigns, words, redirects, start, end };
  }

  private assignment(): Assignment | null {
    const m = /^([A-Za-z_][A-Za-z0-9_]*)(\[[^\]\s$`"']*\])?(\+?)=/.exec(
      this.src.slice(this.pos, this.pos + 300),
    );
    if (!m?.[1]) return null;
    const start = this.pos;
    this.pos += m[0].length;
    const scripts: Script[] = [];
    if (this.src[this.pos] === "(") {
      this.pos++;
      for (;;) {
        this.blank(true);
        if (this.src[this.pos] === ")") break;
        if (this.pos >= this.src.length) throw new ParseError("a list is never closed", this.pos);
        for (const part of this.word().parts) this.collect(part, scripts);
      }
      this.pos++;
      return { name: m[1], append: false, value: null, scripts, start, end: this.pos };
    }
    const c = this.src[this.pos];
    const value: Word =
      c === undefined || META.has(c) ? { parts: [], start: this.pos, end: this.pos } : this.word();
    return {
      name: m[1],
      append: m[3] === "+",
      value: m[2] ? null : value,
      scripts: m[2] ? value.parts.flatMap((p) => scriptsOf(p)) : [],
      start,
      end: this.pos,
    };
  }

  // Redirects ---------------------------------------------------------------------------------

  private static readonly REDIRECT =
    /^(?:\d+|\{[A-Za-z_]\w*\})?(?:<<<|<<-|<<|<>|<&|>>|>&|>\||<|>)|^&>>?/;

  private atRedirect(): boolean {
    const m = Parser.REDIRECT.exec(this.src.slice(this.pos, this.pos + 40));
    if (!m) return false;
    // `<(cmd)` and `>(cmd)` are words, not redirects.
    return !((m[0] === "<" || m[0] === ">") && this.src[this.pos + 1] === "(");
  }

  private redirects(): Redirect[] {
    const list: Redirect[] = [];
    for (;;) {
      this.blank(false);
      if (!this.atRedirect()) return list;
      list.push(this.redirect());
    }
  }

  private redirect(): Redirect {
    const m = Parser.REDIRECT.exec(this.src.slice(this.pos, this.pos + 40));
    if (!m) throw new ParseError("a redirect cannot be read", this.pos);
    this.pos += m[0].length;
    const op = m[0].replace(/^(?:\d+|\{\w+\})/, "");
    this.blank(false);
    const c = this.src[this.pos];
    if (c === undefined || (META.has(c) && !this.src.startsWith("<(", this.pos))) {
      throw new ParseError("a redirect has no target", this.pos);
    }
    const from = this.pos;
    const target = this.word();
    const redirect: Redirect = { op, target, heredoc: null };
    if (op === "<<" || op === "<<-") {
      const raw = this.src.slice(from, this.pos);
      if (/[$`]/.test(raw)) throw new ParseError("a heredoc end mark cannot be read", from);
      const delimiter = target.parts.map((p) => ("text" in p ? p.text : "")).join("");
      this.heredocs.push({
        redirect,
        delimiter,
        strip: op === "<<-",
        literal: /['"\\]/.test(raw),
      });
    }
    return redirect;
  }

  /** Called right after a newline: reads the text of the heredocs announced on the line before. */
  private readHeredocs(): void {
    const waiting = this.heredocs;
    this.heredocs = [];
    for (const doc of waiting) {
      const start = this.pos;
      let end = -1;
      let at = this.pos;
      while (at <= this.src.length) {
        let stop = this.src.indexOf("\n", at);
        if (stop === -1) stop = this.src.length;
        const line = this.src.slice(at, stop);
        if ((doc.strip ? line.replace(/^\t+/, "") : line) === doc.delimiter) {
          end = at;
          this.pos = stop;
          if (this.src[this.pos] === "\n") this.pos++;
          break;
        }
        if (stop === this.src.length) break;
        at = stop + 1;
      }
      if (end === -1) throw new ParseError("a heredoc is never closed", start);
      let body = this.src.slice(start, end);
      if (doc.strip) body = body.replace(/^\t+/gm, "");
      doc.redirect.heredoc = {
        parts: doc.literal
          ? [{ kind: "text", text: body, quoted: true }]
          : this.heredocParts(body, start, doc.strip ? end : null),
        start,
        end,
      };
    }
  }

  private heredocParts(body: string, start: number, wholeEnd: number | null): Part[] {
    const parts: Part[] = [];
    new Parser(body, this.depth + this.nesting + 1).expanding(parts, null);
    return shift(parts, (span) =>
      wholeEnd === null
        ? { start: span.start + start, end: span.end + start }
        : { start, end: wholeEnd },
    );
  }

  // Words -------------------------------------------------------------------------------------

  private word(): Word {
    const start = this.pos;
    const parts: Part[] = [];
    let text = "";
    const flush = () => {
      if (text) parts.push({ kind: "text", text, quoted: false });
      text = "";
    };
    for (;;) {
      const c = this.src[this.pos];
      if (c === undefined) break;
      if ((c === "<" || c === ">") && this.src[this.pos + 1] === "(") {
        flush();
        parts.push(this.processSubstitution());
        continue;
      }
      if (META.has(c)) break;
      if (c === "\\") {
        const next = this.src[this.pos + 1];
        if (next === undefined) throw new ParseError("the command ends with a backslash", this.pos);
        this.pos += 2;
        if (next === "\n") continue;
        flush();
        parts.push({ kind: "text", text: next, quoted: true });
      } else if (c === "'") {
        flush();
        parts.push({ kind: "text", text: this.singleQuoted(), quoted: true });
      } else if (c === '"') {
        flush();
        this.doubleQuoted(parts);
      } else if (c === "$" && this.src[this.pos + 1] === "'") {
        flush();
        this.pos++;
        parts.push({ kind: "text", text: this.ansiQuoted(), quoted: true });
      } else if (c === "$" && this.src[this.pos + 1] === '"') {
        flush();
        this.pos++;
        this.doubleQuoted(parts);
      } else if (c === "$" || c === "`") {
        flush();
        parts.push(this.dollarOrTick(false));
      } else if (c === "*" || c === "?" || c === "[" || (c === "{" && this.braceList())) {
        flush();
        parts.push({ kind: "glob", text: c });
        this.pos++;
      } else {
        text += c;
        this.pos++;
      }
    }
    flush();
    if (this.pos === start) throw new ParseError("a word is missing", this.pos);
    return { parts, start, end: this.pos };
  }

  /** `{12,13}` and `{1..3}` turn into several words. `{owner}` does not. */
  private braceList(): boolean {
    return /^\{[^\s;&|()<>]*(?:,|\.\.)[^\s;&|()<>]*\}/.test(
      this.src.slice(this.pos, this.pos + 500),
    );
  }

  private singleQuoted(): string {
    const end = this.src.indexOf("'", this.pos + 1);
    if (end === -1) throw new ParseError("a single quote is never closed", this.pos);
    const text = this.src.slice(this.pos + 1, end);
    this.pos = end + 1;
    return text;
  }

  private ansiQuoted(): string {
    const from = this.pos;
    this.pos++;
    let out = "";
    for (;;) {
      const c = this.src[this.pos];
      if (c === undefined) throw new ParseError("a quote is never closed", from);
      if (c === "'") {
        this.pos++;
        return out;
      }
      if (c !== "\\") {
        out += c;
        this.pos++;
        continue;
      }
      const m =
        /^\\(?:x([0-9a-fA-F]{1,2})|u([0-9a-fA-F]{1,4})|U([0-9a-fA-F]{1,8})|([0-7]{1,3})|([abeEfnrtv\\'"?]))/.exec(
          this.src.slice(this.pos, this.pos + 12),
        );
      if (!m) throw new ParseError("an escape in $'…' cannot be read", this.pos);
      this.pos += m[0].length;
      const hex = m[1] ?? m[2] ?? m[3];
      const code = hex ? Number.parseInt(hex, 16) : m[4] ? Number.parseInt(m[4], 8) & 255 : -1;
      if (code === 0 || code > 0x10ffff) throw new ParseError("an escape cannot be read", this.pos);
      const simple: Record<string, string> = {
        a: "\x07",
        b: "\b",
        e: "\x1b",
        E: "\x1b",
        f: "\f",
        n: "\n",
        r: "\r",
        t: "\t",
        v: "\v",
      };
      out += code > 0 ? String.fromCodePoint(code) : (simple[m[5] ?? ""] ?? m[5] ?? "");
    }
  }

  private doubleQuoted(parts: Part[]): void {
    const from = this.pos;
    this.pos++;
    const before = parts.length;
    this.expanding(parts, '"', from);
    this.pos++;
    if (parts.length === before) parts.push({ kind: "text", text: "", quoted: true });
  }

  /** Text in which `$` and backticks work but spaces and quotes are plain: "…" and heredocs. */
  private expanding(parts: Part[], close: '"' | null, from = 0): void {
    let text = "";
    const flush = () => {
      if (text) parts.push({ kind: "text", text, quoted: true });
      text = "";
    };
    for (;;) {
      const c = this.src[this.pos];
      if (c === undefined) {
        if (close) throw new ParseError("a double quote is never closed", from);
        break;
      }
      if (c === close) break;
      if (c === "\\") {
        const next = this.src[this.pos + 1];
        if (next === "\n") {
          this.pos += 2;
        } else if (
          next !== undefined &&
          (next === "$" || next === "`" || next === "\\" || next === close)
        ) {
          text += next;
          this.pos += 2;
        } else {
          text += c;
          this.pos++;
        }
      } else if (c === "$" || c === "`") {
        flush();
        parts.push(this.dollarOrTick(true));
      } else {
        text += c;
        this.pos++;
      }
    }
    flush();
  }

  private dollarOrTick(quoted: boolean): Part {
    return this.inner(() => this.readDollarOrTick(quoted));
  }

  private readDollarOrTick(quoted: boolean): Part {
    const start = this.pos;
    if (this.src[this.pos] === "`") {
      let raw = "";
      this.pos++;
      for (;;) {
        const c = this.src[this.pos];
        if (c === undefined) throw new ParseError("a backtick is never closed", start);
        if (c === "`") break;
        if (c === "\\" && /[$`\\]/.test(this.src[this.pos + 1] ?? "")) this.pos++;
        raw += this.src[this.pos];
        this.pos++;
      }
      this.pos++;
      const script = shift(new Parser(raw, this.depth + this.nesting + 1).whole(), {
        start,
        end: this.pos,
      });
      return { kind: "script", script, quoted };
    }
    this.pos++;
    const next = this.src[this.pos];
    if (next === "(") {
      if (this.src[this.pos + 1] === "(") {
        const mark = this.pos;
        try {
          this.pos += 2;
          return { kind: "arith", quoted, scripts: this.rawUntilParens(2) };
        } catch (error) {
          if (!(error instanceof ParseError) || ++this.retries > 12) throw error;
          this.pos = mark;
        }
      }
      this.pos++;
      const script = this.inner(() => this.script());
      this.expect(")");
      return { kind: "script", script, quoted };
    }
    if (next === "[") throw new ParseError("the old $[ ] form cannot be read", start);
    if (next === "{") return this.braceVariable(quoted, start);
    const name = NAME.exec(this.src.slice(this.pos, this.pos + 200))?.[0];
    if (name) {
      this.pos += name.length;
      return { kind: "var", name, quoted, scripts: [] };
    }
    if (next !== undefined && /[0-9@*#?$!-]/.test(next)) {
      this.pos++;
      return { kind: "var", name: next, quoted, scripts: [] };
    }
    return { kind: "text", text: "$", quoted };
  }

  /** `${NAME}` keeps its name. Every other form has an unknown value, but its insides are read. */
  private braceVariable(quoted: boolean, start: number): Part {
    const plain = /^\{([A-Za-z_][A-Za-z0-9_]*|[0-9]+|[@*#?$!-])\}/.exec(
      this.src.slice(this.pos, this.pos + 200),
    );
    if (plain?.[1]) {
      this.pos += plain[0].length;
      return { kind: "var", name: plain[1], quoted, scripts: [] };
    }
    this.pos++;
    const scripts: Script[] = [];
    for (;;) {
      const c = this.src[this.pos];
      if (c === undefined) throw new ParseError("a ${ is never closed", start);
      if (c === "}") {
        this.pos++;
        return { kind: "var", name: "", quoted, scripts };
      }
      if (c === "$" || c === "`") {
        this.collect(this.dollarOrTick(true), scripts);
      } else if (c === "\\") {
        this.pos += 2;
      } else if (c === '"') {
        const parts: Part[] = [];
        this.doubleQuoted(parts);
        for (const p of parts) this.collect(p, scripts);
      } else if (c === "'" && !quoted) {
        this.singleQuoted();
      } else {
        this.pos++;
      }
    }
  }

  private processSubstitution(): Part {
    this.pos += 2;
    const script = this.inner(() => this.script());
    this.expect(")");
    return { kind: "script", script, quoted: true };
  }

  private collect(part: Part, into: Script[]): void {
    into.push(...scriptsOf(part));
  }

  // Helpers -----------------------------------------------------------------------------------

  private nesting = 0;
  /** `$((` may be arithmetic or a subshell. Trying both is limited, so odd input cannot make it slow. */
  private retries = 0;

  private inner<T>(read: () => T): T {
    if (this.nesting + this.depth >= MAX_DEPTH) {
      throw new ParseError("the command is nested too deeply", this.pos);
    }
    this.nesting++;
    try {
      return read();
    } finally {
      this.nesting--;
    }
  }

  /** Skips spaces, joined lines and comments, and newlines too when `lines` is set. */
  private blank(lines: boolean): void {
    for (;;) {
      const c = this.src[this.pos];
      if (c === " " || c === "\t" || c === "\r") {
        this.pos++;
      } else if (c === "\\" && this.src[this.pos + 1] === "\n") {
        this.pos += 2;
      } else if (c === "#" && this.startsWord()) {
        while (this.pos < this.src.length && this.src[this.pos] !== "\n") this.pos++;
      } else if (c === "\n" && lines) {
        this.pos++;
        this.readHeredocs();
      } else {
        return;
      }
    }
  }

  private startsWord(): boolean {
    const before = this.src[this.pos - 1];
    return before === undefined || META.has(before);
  }

  /** The plain word at this position when nothing in it is quoted or expanded, else null. */
  private peekWord(): string | null {
    const m = /^[^\s;&|()<>"'`$\\]+/.exec(this.src.slice(this.pos, this.pos + 200));
    if (!m) return null;
    const after = this.src[this.pos + m[0].length];
    return after === undefined || META.has(after) ? m[0] : null;
  }

  private peekAfterBlank(): string | null {
    this.blank(true);
    return this.peekWord();
  }

  private keyword(word: string): void {
    if (this.peekWord() !== word) throw new ParseError(`"${word}" is missing`, this.pos);
    this.pos += word.length;
  }

  private expect(c: string): void {
    this.blank(true);
    if (this.src[this.pos] !== c) throw new ParseError(`"${c}" is missing`, this.pos);
    this.pos++;
  }
}

/** Every script that runs while this part of a word is worked out. */
export function scriptsOf(part: Part): Script[] {
  if (part.kind === "script") return [part.script];
  if (part.kind === "var" || part.kind === "arith") return part.scripts;
  return [];
}

/** Points every node of a script at one place of the outer text. For text whose inner positions are lost. */
export function shift<T>(tree: T, to: Span | ((span: Span) => Span)): T {
  const map = typeof to === "function" ? to : () => to;
  const walk = (value: unknown): void => {
    if (Array.isArray(value)) {
      for (const v of value) walk(v);
    } else if (value && typeof value === "object") {
      const span = value as Partial<Span>;
      if (typeof span.start === "number" && typeof span.end === "number") {
        Object.assign(span, map({ start: span.start, end: span.end }));
      }
      for (const v of Object.values(value)) walk(v);
    }
  };
  walk(tree);
  return tree;
}
