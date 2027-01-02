import type { WorkbookCell, WorkbookError } from "./workbook.ts";

/** Zero-based row and column in a fixed, rectangular sheet. */
export function workbookAddress(row: number, column: number): string {
  if (!Number.isSafeInteger(row) || row < 0 || !Number.isSafeInteger(column) || column < 0)
    return "";
  let name = "";
  for (let n = column + 1; n > 0; n = Math.floor((n - 1) / 26)) {
    name = String.fromCharCode(65 + ((n - 1) % 26)) + name;
  }
  return name + (row + 1);
}

export function coordinates(address: string): { row: number; column: number } | undefined {
  const match = /^([A-Z]+)([1-9]\d*)$/.exec(address);
  if (!match?.[1] || !match[2]) return undefined;
  let column = 0;
  for (const letter of match[1]) column = 26 * column + letter.charCodeAt(0) - 64;
  return { row: Number(match[2]) - 1, column: column - 1 };
}

type Rows = readonly (readonly string[])[];
/** Check both endpoints before expanding. A typed range must never allocate outside the sheet. */
export function addresses(
  rows: Rows,
  range: string,
  remaining: number = Infinity,
): string[] | "limit" {
  const parts = range
    .toUpperCase()
    .split(":")
    .map((part) => part.trim());
  if (parts.length > 2 || !parts[0]) return [];
  const first = coordinates(parts[0]),
    last = coordinates(parts[1] ?? parts[0]);
  if (!first || !last) return [];
  const top = Math.min(first.row, last.row),
    bottom = Math.max(first.row, last.row);
  const left = Math.min(first.column, last.column),
    right = Math.max(first.column, last.column);
  if (bottom >= rows.length || right >= (rows[0]?.length ?? 0)) return [];
  if ((bottom - top + 1) * (right - left + 1) > remaining) return "limit";
  const result: string[] = [];
  for (let i = top; i <= bottom; i++) {
    const row = rows[i];
    if (!row) return [];
    for (const id of row.slice(left, right + 1)) result.push(id);
  }
  return result;
}

export interface WorkbookReference {
  range: string;
  /** Half-open UTF-16 offsets in the original formula, including its initial equals sign. */
  from: number;
  to: number;
}
type Token = string | WorkbookReference;
const decimal = /^(?:\d+(?:\.\d*)?|\.\d+)(?:[Ee][+-]?\d+)?%?$/;
export function numericInput(input: string): number | undefined {
  const unsigned = input.replace(/^[+-]/, "");
  if (!decimal.test(unsigned)) return undefined;
  return input.endsWith("%") ? Number(input.slice(0, -1)) / 100 : Number(input);
}

function tokens(input: string): Token[] {
  const result: Token[] = [];
  const re =
    /[A-Za-z]+\d+(?:\s*:\s*[A-Za-z]+\d+)?|(?:\d+(?:\.\d*)?|\.\d+)(?:[Ee][+-]?\d+)?%?|[A-Za-z_]+|\S/g;
  for (const match of input.matchAll(re)) {
    const text = match[0].toUpperCase();
    result.push(
      /^[A-Z]+\d/.test(text)
        ? { range: text.replace(/\s/g, ""), from: match.index, to: match.index + text.length }
        : text,
    );
  }
  return result;
}
const maxLength = 2048;
/** Reference tokens are available even while an expression is incomplete. */
export function workbookReferences(input: string): WorkbookReference[] {
  return input.length <= maxLength && input.startsWith("=")
    ? tokens(input).filter((t): t is WorkbookReference => typeof t !== "string")
    : [];
}

export interface Expression {
  parts: (string | string[])[];
  references: string[];
  error?: WorkbookError;
}
/** Collect dependencies in first-use order, including every cell of a referenced rectangle. */
export function expression(rows: Rows, input: string, budget: { remaining: number }): Expression {
  const parts: Expression["parts"] = [];
  if (input.length > maxLength) return { parts, references: [], error: "limit" };
  const refs = new Set<string>();
  let allowance = Math.min(4096, budget.remaining);
  for (const token of tokens(input).slice(1)) {
    if (typeof token === "string") {
      parts.push(token);
      continue;
    }
    const ids = addresses(rows, token.range, allowance);
    if (ids === "limit" || !ids.length)
      return { parts, references: [...refs], error: ids === "limit" ? "limit" : "reference" };
    allowance -= ids.length;
    budget.remaining -= ids.length;
    for (const id of ids) refs.add(id);
    parts.push(ids);
  }
  return { parts, references: [...refs] };
}

type Outcome = { value: number | null; explanation: string; error?: WorkbookError };
/** The dependency pass has resolved all inputs. Parse only arithmetic and the two named aggregates. */
export function evaluate(
  parts: Expression["parts"],
  cells: ReadonlyMap<string, WorkbookCell>,
): Outcome {
  let cursor = 0;
  let error: WorkbookError | undefined;
  const symbols: string[] = [];
  function fail(reason: WorkbookError) {
    error ??= reason;
    return NaN;
  }
  function take(token: string) {
    if (parts[cursor] !== token) return false;
    cursor++;
    return true;
  }
  function read(address: string) {
    const cell = cells.get(address);
    if (cell?.error) return fail(cell.error);
    return typeof cell?.value === "number" ? cell.value : fail("value");
  }
  function aggregate(name: string) {
    if (name !== "SUM" && name !== "AVERAGE") return fail("unsupported");
    if (!take("(")) return fail("syntax");
    const numbers: number[] = [];
    do {
      const arg = parts[cursor++];
      if (!Array.isArray(arg)) return fail("syntax");
      for (const id of arg) numbers.push(read(id));
    } while (take(","));
    if (!take(")")) return fail("syntax");
    const sum = numbers.reduce((a, b) => a + b, 0);
    const value = name === "SUM" ? sum : sum / numbers.length;
    if (!Number.isFinite(value)) return fail("limit");
    symbols.push(name + "(" + numbers.join(", ") + ")");
    return value;
  }
  function atom(depth: number): number {
    if (depth > 64) return fail("limit");
    const item = parts[cursor++];
    if (item === undefined) return fail("syntax");
    if (Array.isArray(item)) {
      if (item.length !== 1 || !item[0]) return fail("syntax");
      const value = read(item[0]);
      symbols.push(value < 0 ? "(" + value + ")" : String(value));
      return value;
    }
    if (item === "(") {
      symbols.push("(");
      const n = add(depth + 1);
      if (!take(")")) return fail("syntax");
      symbols.push(")");
      return n;
    }
    if (item === "+" || item === "-") {
      symbols.push(item);
      const n = atom(depth + 1);
      return item === "-" ? -n : n;
    }
    if (/^[A-Z]/.test(item)) return aggregate(item);
    const value = numericInput(item);
    if (value === undefined) return fail("syntax");
    if (!Number.isFinite(value)) return fail("limit");
    symbols.push(item);
    return value;
  }
  function multiply(depth: number) {
    let value = atom(depth);
    while (!error && (parts[cursor] === "*" || parts[cursor] === "/")) {
      const divide = parts[cursor++] === "/";
      symbols.push(divide ? " ÷ " : " × ");
      const n = atom(depth);
      if (divide && n === 0) return fail("division");
      value = divide ? value / n : value * n;
      if (!Number.isFinite(value)) return fail("limit");
    }
    return value;
  }
  function add(depth: number) {
    let value = multiply(depth);
    while (!error && (parts[cursor] === "+" || parts[cursor] === "-")) {
      const plus = parts[cursor++] === "+";
      symbols.push(plus ? " + " : " − ");
      const n = multiply(depth);
      value = plus ? value + n : value - n;
      if (!Number.isFinite(value)) return fail("limit");
    }
    return value;
  }
  const value = add(0);
  if (cursor !== parts.length) error ??= "syntax";
  if (!Number.isFinite(value)) error ??= "limit";
  return error ? { value: null, explanation: "", error } : { value, explanation: symbols.join("") };
}
