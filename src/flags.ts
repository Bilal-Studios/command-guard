import type { Span } from "./syntax.ts";

/** One word of a command after the shell has worked it out. */
export interface Field {
  /** The exact text, or null when reading alone cannot tell it. */
  value: string | null;
  /** The text with HOLE where something is unknown. */
  shape: string;
  /** An unknown, unquoted piece can turn into several words or none. */
  several: boolean;
  /** As written in the command. */
  raw: string;
  /** Where the word stands in the text being read. Null for words the guard made up. */
  at: Span | null;
}

export const HOLE = "\u0000";

export const known = (value: string): Field => ({
  value,
  shape: value,
  several: false,
  raw: value,
  at: null,
});

export interface FlagSpec {
  /** Flags that take a value, for example `R` and `repo`. */
  values: string[];
  /** Flags without a value. */
  switches: string[];
  /** Stop at the first word that is not a flag, as wrappers such as sudo do. */
  stopAtWord?: boolean;
}

export interface Flags {
  /** Values per flag name, in order. Switches hold an empty list entry. */
  get(...names: string[]): Field[];
  has(...names: string[]): boolean;
  words: Field[];
  /** Flags the spec does not list. */
  strange: Field[];
  /** Words that cannot be told and could be a flag. */
  open: Field[];
}

/** Reads GNU style flags: `-R x`, `-Rx`, `-sd`, `--repo x`, `--repo=x`, `--`. */
export function readFlags(args: Field[], spec: FlagSpec): Flags {
  const found: { name: string; value: Field }[] = [];
  const words: Field[] = [];
  const strange: Field[] = [];
  const open: Field[] = [];
  const none = known("");
  for (let i = 0; i < args.length; i++) {
    const arg = args[i] as Field;
    const { shape } = arg;
    if (arg.value === "--") {
      words.push(...args.slice(i + 1));
      break;
    }
    if (arg.several || shape.startsWith(HOLE)) open.push(arg);
    if (shape.startsWith("--")) {
      const at = shape.indexOf("=");
      const name = shape.slice(2, at === -1 ? undefined : at);
      if (spec.values.includes(name)) {
        const value = at === -1 ? args[++i] : cut(arg, at + 1);
        found.push({ name, value: value ?? none });
        if (at === -1 && value?.several) open.push(value);
      } else {
        if (!spec.switches.includes(name)) strange.push(arg);
        found.push({ name, value: at === -1 ? none : cut(arg, at + 1) });
      }
    } else if (shape.length > 1 && shape.startsWith("-")) {
      for (let at = 1; at < shape.length; at++) {
        const name = shape[at] as string;
        if (spec.values.includes(name)) {
          const rest = shape.slice(at + 1);
          const value = rest ? cut(arg, at + (rest.startsWith("=") ? 2 : 1)) : args[++i];
          found.push({ name, value: value ?? none });
          if (!rest && value?.several) open.push(value);
          break;
        }
        if (!spec.switches.includes(name)) {
          strange.push(arg);
          break;
        }
        found.push({ name, value: none });
      }
    } else {
      if (spec.stopAtWord) {
        words.push(...args.slice(i));
        break;
      }
      words.push(arg);
    }
  }
  return {
    get: (...names) => found.filter((f) => names.includes(f.name)).map((f) => f.value),
    has: (...names) => found.some((f) => names.includes(f.name)),
    words,
    strange,
    open,
  };
}

/** The field without its first `count` characters. */
export function cut(field: Field, count: number): Field {
  return {
    ...field,
    value: field.value === null ? null : field.value.slice(count),
    shape: field.shape.slice(count),
  };
}
