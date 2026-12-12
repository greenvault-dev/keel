import type { DatabaseSync } from "node:sqlite";
import { InvariantError } from "@keel-kit/result/invariant";
import { pragma } from "./pragma.ts";

const QUOTE_CLOSE: Readonly<Record<string, string>> = { "'": "'", '"': '"', "`": "`", "[": "]" };

/**
 * Removes comments and collapses each run of whitespace to one space, outside quoted text. Quoted
 * identifiers keep their text exactly; string literals (single quotes) do too, unless `strings` is `"blank"`,
 * which writes each one as `''` so a scan of the statement text cannot match inside a literal.
 */
export function normalizeSql(sql: string, strings: "keep" | "blank" = "keep"): string {
  let out = "";
  let space = false;
  let i = 0;
  while (i < sql.length) {
    const c = sql[i] ?? "";
    const close = QUOTE_CLOSE[c];
    if (close !== undefined) {
      const end = sql.indexOf(close, i + 1);
      const stop = end === -1 ? sql.length : end + 1;
      if (space && out !== "") out += " ";
      space = false;
      out += c === "'" && strings === "blank" ? "''" : sql.slice(i, stop);
      i = stop;
    } else if (c === "-" && sql[i + 1] === "-") {
      const end = sql.indexOf("\n", i);
      i = end === -1 ? sql.length : end;
      space = true;
    } else if (c === "/" && sql[i + 1] === "*") {
      const end = sql.indexOf("*/", i + 2);
      i = end === -1 ? sql.length : end + 2;
      space = true;
    } else if (/\s/.test(c)) {
      space = true;
      i++;
    } else {
      if (space && out !== "") out += " ";
      space = false;
      out += c;
      i++;
    }
  }
  return out;
}

/**
 * Splits a normalized CREATE TABLE at its top-level parentheses: the column and constraint definitions, one
 * per entry, and the table options after the closing parenthesis (`STRICT`, `WITHOUT ROWID`).
 */
export function tableParts(sql: string): { items: string[]; options: string } {
  const items: string[] = [];
  let depth = 0;
  let start = -1;
  let i = 0;
  while (i < sql.length) {
    const c = sql[i] ?? "";
    const close = QUOTE_CLOSE[c];
    if (close !== undefined) {
      const end = sql.indexOf(close, i + 1);
      i = end === -1 ? sql.length : end + 1;
      continue;
    }
    if (c === "(") {
      depth++;
      if (depth === 1) start = i + 1;
    } else if (c === ")") {
      depth--;
      if (depth === 0) {
        items.push(sql.slice(start, i).trim());
        return { items, options: sql.slice(i + 1).trim() };
      }
    } else if (c === "," && depth === 1) {
      items.push(sql.slice(start, i).trim());
      start = i + 1;
    }
    i++;
  }
  throw new InvariantError(`cannot read the column list of: ${sql}`);
}

interface SchemaRow {
  type: string;
  name: string;
  tbl_name: string;
  sql: string;
}

function schemaRow(row: Readonly<Record<string, unknown>>): SchemaRow[] {
  const { type, name, tbl_name, sql } = row;
  if (
    typeof type !== "string" ||
    typeof name !== "string" ||
    typeof tbl_name !== "string" ||
    typeof sql !== "string"
  ) {
    return [];
  }
  return [{ type, name, tbl_name, sql }];
}

const TYPE_ORDER: Readonly<Record<string, number>> = { table: 0, index: 1, view: 2, trigger: 3 };

const byCodePoint = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

/**
 * A text form of the main schema for guards' snapshot gate (`compareSnapshot({ actual })`): `user_version`,
 * then tables, indexes, views and triggers, each group sorted by name, so the text depends on the schema
 * and not on the order objects were created in. A table lists one column or constraint per line, so a diff
 * points at the line that changed; other objects show their CREATE statement. Comments and whitespace runs
 * in the stored SQL are normalized away. SQLite's internal objects (`sqlite_*`, automatic indexes) and the
 * shadow tables of virtual tables are left out. The text ends with a newline.
 */
export function catalogSnapshot(db: DatabaseSync): string {
  const shadow = new Set(
    db
      .prepare("SELECT name FROM pragma_table_list WHERE schema = 'main' AND type = 'shadow'")
      .all()
      .map((r) => String(r["name"])),
  );
  const rows = db
    .prepare(
      "SELECT type, name, tbl_name, sql FROM main.sqlite_schema WHERE sql IS NOT NULL AND name NOT LIKE 'sqlite\\_%' ESCAPE '\\'",
    )
    .all()
    .flatMap(schemaRow)
    .filter((r) => !shadow.has(r.name))
    .toSorted(
      (a, b) =>
        (TYPE_ORDER[a.type] ?? 9) - (TYPE_ORDER[b.type] ?? 9) || byCodePoint(a.name, b.name),
    );
  const lines = [`user_version ${String(pragma(db, "user_version"))}`];
  for (const row of rows) {
    const sql = normalizeSql(row.sql);
    if (row.type === "table" && !/^CREATE VIRTUAL TABLE /i.test(sql)) {
      const { items, options } = tableParts(sql);
      lines.push(`table ${row.name}${options === "" ? "" : ` ${options}`}`);
      for (const item of items) lines.push(`  ${item}`);
    } else {
      const on = row.type === "index" || row.type === "trigger" ? ` on ${row.tbl_name}` : "";
      lines.push(`${row.type} ${row.name}${on}`, `  ${sql}`);
    }
  }
  return `${lines.join("\n")}\n`;
}
