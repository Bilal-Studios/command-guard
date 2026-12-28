/**
 * A small reader for the part of bash that agents write. It only builds a tree. It never runs anything.
 * Anything it cannot read throws ParseError, and the policy then asks a person.
 */

export interface Span {
  start: number;
  end: number;
}

/** One piece of a word. `quoted` pieces do not split into several words. */
export type Part =
  | { kind: "text"; text: string; quoted: boolean }
  | { kind: "var"; name: string; quoted: boolean; scripts: Script[] }
  | { kind: "script"; script: Script; quoted: boolean }
  | { kind: "arith"; quoted: boolean; scripts: Script[] }
  | { kind: "glob"; text: string };

export interface Word extends Span {
  parts: Part[];
}

export interface Assignment extends Span {
  name: string;
  append: boolean;
  /** Null for arrays, whose value is not tracked. */
  value: Word | null;
  scripts: Script[];
}

export interface Redirect {
  op: string;
  target: Word | null;
  /** The text a heredoc feeds in. */
  heredoc: Word | null;
}

export type Node =
  | (Span & { type: "simple"; assigns: Assignment[]; words: Word[]; redirects: Redirect[] })
  | (Span & { type: "pipe"; items: Node[]; negated: boolean })
  | (Span & { type: "and" | "or"; left: Node; right: Node })
  | (Span & { type: "group" | "subshell"; body: Script; redirects: Redirect[] })
  | (Span & {
      type: "if";
      branches: { test: Script; body: Script }[];
      otherwise: Script | null;
      redirects: Redirect[];
    })
  | (Span & { type: "loop"; until: boolean; test: Script; body: Script; redirects: Redirect[] })
  | (Span & {
      type: "for";
      name: string;
      /** Null when the loop runs over the arguments or is a counting loop. */
      words: Word[] | null;
      body: Script;
      redirects: Redirect[];
    })
  | (Span & {
      type: "case";
      subject: Word;
      arms: { patterns: Word[]; body: Script }[];
      redirects: Redirect[];
    })
  | (Span & { type: "function"; name: string; body: Node })
  /** `[[ … ]]` and `(( … ))`: a test. Only substitutions inside it can run something. */
  | (Span & { type: "test"; scripts: Script[] });

export interface Script {
  items: { node: Node; background: boolean }[];
}

export class ParseError extends Error {
  readonly at: number;
  constructor(message: string, at: number) {
    super(message);
    this.at = at;
  }
}
