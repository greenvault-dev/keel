// The repository scan: tracked paths and contents (of the working tree or a commit's tree), commit messages and
// named texts such as a pull request's title. A finding is a location, a line and a class, never text. Part of
// the dependency-free leak layer.
import { lstatSync, readFileSync, readlinkSync, statSync } from "node:fs";
import { join } from "node:path";
import { isBinary, nulLines } from "./bytes.ts";
import {
  type CommitSelection,
  commitMessages,
  git,
  isRepository,
  listTracked,
  rangeEnds,
  readBlobs,
  resolves,
  SUBMODULE_MODE,
  type TrackedEntry,
} from "./git.ts";
import { brandInBytes, type LeakClass, type LeakTerms, scanLine } from "./match.ts";

/** A leak class, or "nul": a NUL byte in a text file, which hides the file from grep. */
export type ScanClass = LeakClass | "nul";

export interface ScanFinding {
  readonly where: string;
  /** 1-based; 0 is the path itself or a binary file. */
  readonly line: number;
  readonly rule: ScanClass;
}

/** Every line's NUL and leak classes, in line order, NUL first. NULs read as spaces for the leak classes. */
export function scanText(where: string, text: string, terms: LeakTerms): ScanFinding[] {
  const nuls = new Set(nulLines(text));
  const findings: ScanFinding[] = [];
  text.split("\n").forEach((line, index) => {
    if (nuls.has(index + 1)) findings.push({ where, line: index + 1, rule: "nul" });
    for (const rule of scanLine(line.replaceAll("\0", " "), terms))
      findings.push({ where, line: index + 1, rule });
  });
  return findings;
}

/** A text file is scanned by line; a binary file only for brand terms in its raw bytes, reported as line 0. */
export function scanBytes(where: string, bytes: Uint8Array, terms: LeakTerms): ScanFinding[] {
  if (!isBinary(bytes))
    return scanText(where, new TextDecoder("utf-8", { ignoreBOM: true }).decode(bytes), terms);
  return brandInBytes(bytes, terms) ? [{ where, line: 0, rule: "brand" }] : [];
}

export interface RunOptions {
  readonly root: string;
  readonly terms: LeakTerms;
  /** Scan the tree of this commit instead of the working tree. */
  readonly rev?: string;
  readonly commits?: CommitSelection;
  /** Named texts, such as a pull request's title, scanned by line under their name. */
  readonly meta?: Readonly<Record<string, string>>;
}

export interface RunReport {
  readonly scanned: number;
  readonly findings: readonly ScanFinding[];
  /** How many paths matched and are shown as path#N. */
  readonly withheld: number;
}

/**
 * The scan's own failures, checked in this order before anything is read: `root` is no directory, `root` is in no
 * git repository, `rev` names no tree, the commit range is not of the form `a..b` or `a...b`, a revision of the
 * commit selection names no commit. `unreadable` is any later git or read error. None carries git's own output.
 */
export const RUN_FAILURES = [
  "no_root",
  "not_a_repository",
  "unknown_rev",
  "bad_range",
  "unknown_commits",
  "unreadable",
] as const;
export type RunFailure = (typeof RUN_FAILURES)[number];

export type RunOutcome =
  | { readonly ok: true; readonly report: RunReport }
  | { readonly ok: false; readonly failure: RunFailure };

// Working-tree bytes of a tracked file; a symlink is scanned as its target text, a file missing from the working
// tree is read from the index.
function readWorkingCopy(root: string, entry: TrackedEntry): Uint8Array {
  const absolute = join(root, entry.path);
  try {
    return lstatSync(absolute).isSymbolicLink()
      ? new TextEncoder().encode(readlinkSync(absolute))
      : readFileSync(absolute);
  } catch {
    return git(root, ["cat-file", "blob", entry.oid]);
  }
}

function scan(options: RunOptions): RunReport {
  const { root, terms } = options;
  const entries = listTracked(root, options.rev);
  const blobs =
    options.rev === undefined
      ? undefined
      : readBlobs(
          root,
          entries.filter((e) => e.mode !== SUBMODULE_MODE).map((e) => e.oid),
        );
  const findings: ScanFinding[] = [];
  let withheld = 0;
  entries.forEach((entry, index) => {
    const pathHits = scanLine(entry.path, terms);
    // A path that itself matches is never printed: it is reported by its 1-based position in the listing.
    const label = pathHits.length > 0 ? `path#${index + 1}` : entry.path;
    if (pathHits.length > 0) withheld++;
    for (const rule of pathHits) findings.push({ where: label, line: 0, rule });
    if (entry.mode === SUBMODULE_MODE) return;
    findings.push(
      ...scanBytes(label, blobs?.get(entry.oid) ?? readWorkingCopy(root, entry), terms),
    );
  });
  if (options.commits !== undefined) {
    for (const { sha, message } of commitMessages(root, options.commits))
      findings.push(...scanText(`commit ${sha}`, message, terms));
  }
  for (const [where, text] of Object.entries(options.meta ?? {}))
    findings.push(...scanText(where, text, terms));
  return { scanned: entries.length, findings, withheld };
}

function isDirectory(path: string): boolean {
  try {
    return statSync(path).isDirectory();
  } catch {
    return false;
  }
}

function preflight(options: RunOptions): RunFailure | undefined {
  const { root, rev, commits } = options;
  if (!isDirectory(root)) return "no_root";
  if (!isRepository(root)) return "not_a_repository";
  if (rev !== undefined && !resolves(root, rev, "tree")) return "unknown_rev";
  if (commits === undefined) return undefined;
  const revisions = commits.kind === "range" ? rangeEnds(commits.range) : [commits.rev];
  if (revisions === undefined) return "bad_range";
  return revisions.every((r) => resolves(root, r, "commit")) ? undefined : "unknown_commits";
}

/** Scans the tracked files, the selected commit messages and the named texts. */
export function runScan(options: RunOptions): RunOutcome {
  const failure = preflight(options);
  if (failure !== undefined) return { ok: false, failure };
  try {
    return { ok: true, report: scan(options) };
  } catch {
    return { ok: false, failure: "unreadable" };
  }
}
