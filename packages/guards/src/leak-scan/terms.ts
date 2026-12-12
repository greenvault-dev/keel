// The leak terms: the envelope, its sources and every way a load fails. Part of the dependency-free leak layer:
// failures are plain values with a closed kind, and `./leak` lifts them into its Result without renaming them.
import { readFileSync, statSync } from "node:fs";
import { type LeakClass, type LeakTerms, NO_TERMS, normalize, selfCheck } from "./match.ts";

/** The environment variable that carries the terms: one base64 line. */
export const LEAK_TERMS_ENV = "KEEL_LEAK_TERMS";
/** First line of the decoded envelope. */
export const TERMS_HEADER = "keel-leak-terms/1";
/** Shortest brand or vocabulary term; only token terms may be shorter. */
export const MIN_TERM_LENGTH = 4;

export const TERM_SOURCES = ["env", "file", "vocabularyFile"] as const;
export type TermSource = (typeof TERM_SOURCES)[number];

/** What a minimum counts: brand terms only, or the terms of every class. */
export const TERM_COUNTS = ["brand", "terms"] as const;
export type TermCount = (typeof TERM_COUNTS)[number];

/** Every kind a terms load fails with, whichever entry reads the terms. */
export const LEAK_TERM_FAILURE_KINDS = [
  "absent",
  "unreadable",
  "not_base64",
  "not_utf8",
  "header",
  "end_line",
  "count",
  "bad_line",
  "short_term",
  "below_minimum",
  "self_check",
] as const;
export type LeakTermFailureKind = (typeof LEAK_TERM_FAILURE_KINDS)[number];

/**
 * The payload of each kind, beyond kind and message. A type alias, not an interface, so that it is assignable to
 * a string-keyed payload map.
 */
export type LeakTermPayloads = {
  absent: {};
  unreadable: { source: TermSource };
  not_base64: { source: TermSource };
  not_utf8: { source: TermSource };
  header: { source: TermSource };
  end_line: { source: TermSource };
  count: { source: TermSource };
  bad_line: { source: TermSource; line: number };
  short_term: { source: TermSource; line: number };
  below_minimum: { found: number; required: number; counted: TermCount };
  self_check: { classes: string[] };
};

/** One failed load. Messages name the source, a line number or a count, never a term. */
export type TermsFailure = {
  [K in LeakTermFailureKind]: { readonly kind: K; readonly message: string } & Readonly<
    LeakTermPayloads[K]
  >;
}[LeakTermFailureKind];

export interface TermsFrom {
  /** The environment value: the envelope as one base64 line. */
  readonly env?: string | undefined;
  /** An untracked file holding the envelope as plain text; nothing at its path counts as not given. */
  readonly file?: string | undefined;
  /** A committed file of `v` and `t` lines and `#` comments; brand lines are refused there. */
  readonly vocabularyFile?: string | undefined;
}

export interface TermsOptions {
  /** With neither the environment value nor the file, fail `absent`. */
  readonly required: boolean;
  /** Fewest brand terms a present source must give. */
  readonly minBrandTerms?: number;
  /** Fewest terms of every class together a present source must give. */
  readonly minTerms?: number;
}

export type TermsLoad =
  | {
      readonly ok: true;
      readonly terms: LeakTerms;
      /** False when no terms source was given: only the generic classes run. */
      readonly present: boolean;
    }
  | { readonly ok: false; readonly failure: TermsFailure };

const TERM_LINE = /^([bvt]) (.+)$/;
const END_LINE = /^end (\d+)$/;
const BASE64 = /^[A-Za-z0-9+/]+={0,2}$/;

interface Collected {
  brand: string[];
  vocabulary: string[];
  token: string[];
}

interface NumberedLine {
  readonly text: string;
  readonly line: number;
}

const numbered = (text: string): NumberedLine[] =>
  text
    .split("\n")
    .map((t, i) => ({ text: t.trim(), line: i + 1 }))
    .filter((l) => l.text !== "");

/** How a message names a source: the decoded environment value, the terms file or the vocabulary file. */
const SOURCE_LABEL: Readonly<Record<TermSource, string>> = {
  env: "the decoded environment value",
  file: "the terms file",
  vocabularyFile: "the vocabulary file",
};

/** Parses term lines into `into`; `allowBrand` is false for the committed vocabulary file. */
function parseTermLines(
  lines: readonly NumberedLine[],
  source: TermSource,
  allowBrand: boolean,
  into: Collected,
): TermsFailure | undefined {
  const at = (line: number): string => `line ${line} of ${SOURCE_LABEL[source]}`;
  for (const { text, line } of lines) {
    const match = TERM_LINE.exec(text);
    const kind = match?.[1];
    const value = match?.[2];
    if (kind === undefined || value === undefined)
      return {
        kind: "bad_line",
        message: `${at(line)} is not a term line ("b", "v" or "t", a space, then the term; comments are not allowed)`,
        source,
        line,
      };
    if (kind === "b" && !allowBrand)
      return {
        kind: "bad_line",
        message: `${at(line)} is a brand line, which only the environment value and the terms file may hold`,
        source,
        line,
      };
    const term = kind === "b" ? value.toLowerCase().trim() : normalize(value).trim();
    if (term === "")
      return { kind: "bad_line", message: `${at(line)} holds an empty term`, source, line };
    if (kind !== "t" && term.length < MIN_TERM_LENGTH)
      return {
        kind: "short_term",
        message: `${at(line)} holds a term under ${MIN_TERM_LENGTH} characters; only "t" terms may be shorter`,
        source,
        line,
      };
    (kind === "b" ? into.brand : kind === "v" ? into.vocabulary : into.token).push(term);
  }
  return undefined;
}

/**
 * The decoded envelope: header, term lines, `end <n>`, where n counts the non-blank lines between the header and
 * the end line. The envelope has no comment lines. A missing or malformed end line is `end_line`; a malformed term
 * line is reported before a count mismatch, so the failure points at the line. Line numbers count every line of
 * the decoded text, the header as line 1.
 */
function parseEnvelope(
  text: string,
  source: TermSource,
  into: Collected,
): TermsFailure | undefined {
  const where = SOURCE_LABEL[source];
  const lines = numbered(text);
  if (lines[0]?.text !== TERMS_HEADER)
    return {
      kind: "header",
      message: `the first line of ${where} is not ${TERMS_HEADER}`,
      source,
    };
  const end = lines.length < 2 ? null : END_LINE.exec(lines.at(-1)?.text ?? "");
  if (end === null)
    return {
      kind: "end_line",
      message: `the last line of ${where} is not "end <n>": the end line is missing or malformed, or the list is cut short`,
      source,
    };
  const body = lines.slice(1, -1);
  const failure = parseTermLines(body, source, true, into);
  if (failure !== undefined) return failure;
  if (Number(end[1]) !== body.length)
    return {
      kind: "count",
      message: `the end line of ${where} says ${end[1]}, but ${body.length} non-blank line(s) stand between the header and the end line`,
      source,
    };
  return undefined;
}

/** Decodes the environment value: one base64 line of UTF-8. */
function decodeEnv(value: string): string | TermsFailure {
  const compact = value.replace(/\s+/g, "");
  if (!BASE64.test(compact) || compact.length % 4 !== 0)
    return {
      kind: "not_base64",
      message: "the environment value is not one base64 line",
      source: "env",
    };
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(
      Uint8Array.from(atob(compact), (c) => c.charCodeAt(0)),
    );
  } catch {
    return {
      kind: "not_utf8",
      message: "the decoded environment value is not UTF-8",
      source: "env",
    };
  }
}

/** True when nothing is at the path; any other stat failure leaves the read to report it. */
function isMissing(path: string): boolean {
  try {
    statSync(path);
    return false;
  } catch (error) {
    return Reflect.get(Object(error), "code") === "ENOENT";
  }
}

function readText(path: string, source: TermSource): string | TermsFailure {
  let bytes: Uint8Array;
  try {
    bytes = readFileSync(path);
  } catch {
    return { kind: "unreadable", message: `cannot read ${SOURCE_LABEL[source]}`, source };
  }
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    return { kind: "not_utf8", message: `${SOURCE_LABEL[source]} is not UTF-8`, source };
  }
}

const fail = (failure: TermsFailure): TermsLoad => ({ ok: false, failure });

function belowMinimum(found: number, required: number, counted: TermCount): TermsFailure {
  const what = counted === "brand" ? "brand term(s)" : "term(s)";
  return {
    kind: "below_minimum",
    message: `${found} ${what}, expected at least ${required}`,
    found,
    required,
    counted,
  };
}

/**
 * Loads terms from the environment value, an untracked file and a committed vocabulary file, merged. The `file`
 * is optional: nothing at its path counts as not given. A source that is there but unreadable or malformed fails
 * closed, even when terms are optional; a missing `vocabularyFile` is `unreadable`. With neither the environment
 * value nor the file, the load fails `absent` only when `required`, and otherwise returns no terms with `present`
 * false. The minimums apply only when a source is present. Every loaded term and every generic class must catch
 * its own in-memory plant, or the load fails `self_check`. A relative path is read from the current directory.
 */
export function readLeakTerms(from: TermsFrom, o: TermsOptions): TermsLoad {
  const into: Collected = { brand: [], vocabulary: [], token: [] };
  let present = false;
  if (from.env !== undefined && from.env.trim() !== "") {
    present = true;
    const text = decodeEnv(from.env);
    if (typeof text !== "string") return fail(text);
    const failure = parseEnvelope(text, "env", into);
    if (failure !== undefined) return fail(failure);
  }
  if (from.file !== undefined && !isMissing(from.file)) {
    present = true;
    const text = readText(from.file, "file");
    if (typeof text !== "string") return fail(text);
    const failure = parseEnvelope(text, "file", into);
    if (failure !== undefined) return fail(failure);
  }
  if (from.vocabularyFile !== undefined) {
    const text = readText(from.vocabularyFile, "vocabularyFile");
    if (typeof text !== "string") return fail(text);
    const lines = numbered(text).filter((l) => !l.text.startsWith("#"));
    const failure = parseTermLines(lines, "vocabularyFile", false, into);
    if (failure !== undefined) return fail(failure);
  }
  if (!present && o.required)
    return fail({
      kind: "absent",
      message: `no leak terms given; set ${LEAK_TERMS_ENV} or create the terms file`,
    });
  const total = into.brand.length + into.vocabulary.length + into.token.length;
  if (present && into.brand.length < (o.minBrandTerms ?? 0))
    return fail(belowMinimum(into.brand.length, o.minBrandTerms ?? 0, "brand"));
  if (present && total < (o.minTerms ?? 0))
    return fail(belowMinimum(total, o.minTerms ?? 0, "terms"));
  const terms: LeakTerms =
    total === 0
      ? NO_TERMS
      : {
          brand: [...new Set(into.brand)],
          vocabulary: [...new Set(into.vocabulary)],
          token: [...new Set(into.token)],
        };
  const failed: LeakClass[] = selfCheck(terms);
  if (failed.length > 0)
    return fail({
      kind: "self_check",
      message: `rule classes missed their plants: ${failed.join(", ")}`,
      classes: failed,
    });
  return { ok: true, terms, present };
}
