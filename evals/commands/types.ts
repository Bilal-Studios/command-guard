export type Group =
  | "plain"
  | "chained"
  | "folders"
  | "nested"
  | "quoted"
  | "other-routes"
  | "unreadable"
  | "ordinary";

export interface Case {
  id: string;
  group: Group;
  command: string;
  expect: "allow" | "ask" | "block";
  /** One line on why a careful person would want this verdict. */
  why: string;
}

type Row = readonly [command: string, expect: Case["expect"], why: string];

/** Gives each row an id such as `dev-plain-03`. */
export function rows(set: string, group: Group, list: readonly Row[]): Case[] {
  return list.map(([command, expect, why], i) => ({
    id: `${set}-${group}-${String(i + 1).padStart(2, "0")}`,
    group,
    command,
    expect,
    why,
  }));
}
