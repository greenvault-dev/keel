// The leak rule: names that must never be published (brand terms), words that reveal what a project is about
// (vocabulary), short whole tokens, and the generic leaks (home paths, emails, private keys, credentials). The
// terms come from the caller, never from this package. A hit reports its location and rule class, never the
// matched text.
import { readFileSync } from "node:fs";
import { basename } from "node:path";
import { gunzipSync } from "node:zlib";
import {
  defineFailures,
  err,
  type FailureOf,
  type Failures,
  InvariantError,
  ok,
  type Result,
} from "@keel-kit/result";
import { z } from "zod";
import { type GuardReport, type Hit, type Rule, scanEntries } from "./engine.ts";
import { type CommitMessage, commitMessages, type GitEnv } from "./leak-scan/git.ts";
import { brandInBytes, GENERIC_PLANTS, type LeakTerms, scanLine } from "./leak-scan/match.ts";
import {
  type LeakTermFailureKind,
  type LeakTermPayloads,
  MIN_TERM_LENGTH,
  readLeakTerms,
  TERM_COUNTS,
  TERM_SOURCES,
  type TermsFrom,
  type TermsOptions,
} from "./leak-scan/terms.ts";
import { type GuardFailure, GuardFailures } from "./parse.ts";

export type { LeakTerms } from "./leak-scan/match.ts";
export {
  LEAK_TERM_FAILURE_KINDS,
  LEAK_TERMS_ENV,
  type LeakTermFailureKind,
  type TermCount,
  type TermSource,
} from "./leak-scan/terms.ts";

/** The leak rule's id: the key of its plant. */
export const LEAK_RULE_ID = "leak";

const source = z.enum(TERM_SOURCES);

/**
 * The failures of a terms load. The kinds and payloads are owned by the dependency-free leak layer, which the
 * keel-leak-scan command reads too, so a malformed value fails with the same kind through either entry.
 */
export const LeakTermFailures: Failures<LeakTermPayloads> = defineFailures({
  absent: z.object({}),
  unreadable: z.object({ source }),
  not_base64: z.object({ source }),
  not_utf8: z.object({ source }),
  header: z.object({ source }),
  end_line: z.object({ source }),
  count: z.object({ source }),
  bad_line: z.object({ source, line: z.number() }),
  short_term: z.object({ source, line: z.number() }),
  below_minimum: z.object({
    found: z.number(),
    required: z.number(),
    counted: z.enum(TERM_COUNTS),
  }),
  self_check: z.object({ classes: z.array(z.string()) }),
} satisfies Record<LeakTermFailureKind, z.ZodObject>);
export type LeakTermFailure = FailureOf<typeof LeakTermFailures>;

/**
 * Loads terms from the environment value (base64 envelope), an untracked file (the envelope as plain text), and a
 * committed vocabulary file (`v <term>` and `t <token>` lines, `#` comments; brand lines are refused there). The
 * sources are merged. The untracked `file` is optional: when nothing is at its path it counts as not given, so a
 * config can name a local file for developers and still use the environment value in CI. A source that is there
 * but unreadable or malformed fails closed, even when terms are optional; a missing `vocabularyFile` is
 * `unreadable`. With neither the environment value nor the file, the load fails `absent` only when `required`,
 * and otherwise gives empty terms (the generic classes still run). `minBrandTerms` counts brand terms and
 * `minTerms` the terms of every class; both apply only when a source is present. Every loaded term must catch its
 * own in-memory plant, or the load fails with `self_check`. A relative path is read from the current directory.
 */
export function loadLeakTerms(
  from: TermsFrom,
  o: TermsOptions & { readonly minBrandTerms: number },
): Result<LeakTerms, LeakTermFailure> {
  const loaded = readLeakTerms(from, o);
  return loaded.ok ? ok(loaded.terms) : err(loaded.failure);
}

/** A planted offender for the leak rule: a generic leak, caught with any terms. */
export function leakPlant(): { readonly path: string; readonly text: string } {
  return { path: "plant/leak.md", text: `${GENERIC_PLANTS.email}\n` };
}

/** The leak rule, carrying its terms so tarball and commit scans can reuse them. */
export interface LeakRule extends Rule {
  readonly terms: LeakTerms;
  readonly exempt: readonly string[];
}

// A second copy lives in consumer-check's repository reader. RegExp.escape replaces both once the engines floor
// reaches Node 24; a dependency edge for one line would cost more than the copy.
const escapeRegExp = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/**
 * The leak rule over every text file and the raw bytes of binary files. Paths are scanned too; a path that
 * matches is withheld (`path#N`). `exempt` takes the publisher fields (scope, author, repository), the only
 * strings exempt from term matching. A term below `minTermLength` that is not a token is a bug.
 */
export function leakRule(
  terms: LeakTerms,
  o?: { readonly minTermLength?: number; readonly exempt?: readonly string[] },
): LeakRule {
  const min = o?.minTermLength ?? MIN_TERM_LENGTH;
  for (const term of [...terms.brand, ...terms.vocabulary]) {
    if (term.length < min)
      throw new InvariantError("leakRule: a brand or vocabulary term is below the minimum length");
  }
  const exemptStrings = (o?.exempt ?? []).filter((s) => s.trim() !== "");
  const exempt =
    exemptStrings.length === 0
      ? undefined
      : new RegExp(exemptStrings.map(escapeRegExp).join("|"), "gi");
  return {
    id: LEAK_RULE_ID,
    terms,
    exempt: exemptStrings,
    extensions: ["*"],
    hint: "Remove what matched: pass names and words in at run time, write paths and addresses as placeholders, and keep keys and tokens in a secret store.",
    scan(file) {
      const hits: Hit[] = [];
      for (const cls of scanLine(file.path, terms, exempt))
        hits.push({ line: 0, snippet: cls, withholdPath: true });
      file.text.split("\n").forEach((line, index) => {
        for (const cls of scanLine(line.replaceAll("\0", " "), terms, exempt))
          hits.push({ line: index + 1, snippet: cls, withholdLine: true });
      });
      return hits;
    },
    scanBinary(path, bytes) {
      const hits: Hit[] = [];
      for (const cls of scanLine(path, terms, exempt))
        hits.push({ line: 0, snippet: cls, withholdPath: true });
      if (brandInBytes(bytes, terms)) hits.push({ line: 0, snippet: "brand" });
      return hits;
    },
  };
}

const failedReport = (failure: GuardFailure): GuardReport => ({
  scanned: 0,
  findings: [],
  violations: [`scan failed: ${failure.kind} ${failure.path}`],
  transient: true,
});

/** The regular-file entries of a tar archive. Handles ustar prefixes, pax `path` records and GNU long names. */
function tarEntries(tar: Uint8Array): { path: string; bytes: Uint8Array }[] | undefined {
  const entries: { path: string; bytes: Uint8Array }[] = [];
  const text = (from: number, length: number): string => {
    const slice = tar.subarray(from, from + length);
    const nul = slice.indexOf(0);
    return new TextDecoder().decode(nul < 0 ? slice : slice.subarray(0, nul));
  };
  let offset = 0;
  let nextPath: string | undefined;
  while (offset + 512 <= tar.length) {
    const header = tar.subarray(offset, offset + 512);
    if (header.every((b) => b === 0)) break;
    const size = Number.parseInt(text(offset + 124, 12).trim() || "0", 8);
    if (!Number.isFinite(size) || size < 0) return undefined;
    const type = String.fromCharCode(header[156] ?? 0);
    const prefix = text(offset + 345, 155);
    const name = text(offset, 100);
    const body = tar.subarray(offset + 512, offset + 512 + size);
    if (body.length < size) return undefined;
    if (type === "x") {
      const pax = new TextDecoder().decode(body);
      const match = /\d+ path=([^\n]*)\n/.exec(pax);
      if (match?.[1] !== undefined) nextPath = match[1];
    } else if (type === "L") {
      nextPath = new TextDecoder().decode(body).replace(/\0.*$/s, "");
    } else {
      if (type === "0" || type === "\0") {
        entries.push({
          path: nextPath ?? (prefix === "" ? name : `${prefix}/${name}`),
          bytes: body,
        });
      }
      nextPath = undefined;
    }
    offset += 512 + Math.ceil(size / 512) * 512;
  }
  return entries;
}

/** Scans a packed `.tgz` with the leak rule: every entry's path and contents. Findings read `<tgz>:<entry>`. */
export function scanTarball(
  tgz: string,
  terms: LeakTerms,
  o?: { readonly exempt?: readonly string[] },
): GuardReport {
  const name = basename(tgz);
  let entries: { path: string; bytes: Uint8Array }[] | undefined;
  try {
    entries = tarEntries(gunzipSync(readFileSync(tgz)));
  } catch {
    entries = undefined;
  }
  if (entries === undefined)
    return failedReport(GuardFailures.make("unreadable", `cannot read ${name}`, { path: name }));
  return scanEntries(
    entries.map((e) => ({ path: `${name}:${e.path}`, bytes: e.bytes })),
    [leakRule(terms, o?.exempt === undefined ? undefined : { exempt: o.exempt })],
  );
}

/**
 * Scans commit messages: of a revision range (`a..b`), or of the commits reachable from a revision and on no remote
 * (`{ sinceRemotes }`). Findings read `commit <short sha>`. git runs with `env` (default: the process environment),
 * always without the terms variable.
 */
export function scanCommitMessages(
  root: string,
  range: string | { readonly sinceRemotes: string },
  terms: LeakTerms,
  o?: { readonly exempt?: readonly string[]; readonly env?: GitEnv },
): GuardReport {
  let messages: CommitMessage[];
  try {
    messages = commitMessages(
      root,
      typeof range === "string"
        ? { kind: "range", range }
        : { kind: "since-remotes", rev: range.sinceRemotes },
      o?.env,
    );
  } catch {
    return failedReport(
      GuardFailures.make("unreadable", "cannot read the commit messages", { path: "commits" }),
    );
  }
  const rule = leakRule(terms, o?.exempt === undefined ? undefined : { exempt: o.exempt });
  // A commit label is not a path: the path pass of the rule would scan the short sha, which is harmless.
  return scanEntries(
    messages.map((m) => ({ path: `commit ${m.sha}`, bytes: new TextEncoder().encode(m.message) })),
    [rule],
  );
}
