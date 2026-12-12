// The engine: rules over a whole tree (runGuard) or in-memory files (scanSources), the shrink-only ledger, and
// the anti-vacuity checks (a file floor and a planted offender per rule).
import { lstatSync, readdirSync, readFileSync, readlinkSync } from "node:fs";
import { join, matchesGlob } from "node:path";
import { isBinary, nulLines } from "./leak-scan/bytes.ts";
import { listWorkingPaths } from "./leak-scan/git.ts";
import { collectFailures, type GuardFailure, GuardFailures, type SourceFile } from "./parse.ts";

export { isBinary, NUL_FLOOR } from "./leak-scan/bytes.ts";

/** One hit of a rule in one file. `line` is 1-based; 0 means the path itself or a binary file. */
export interface Hit {
  readonly line: number;
  readonly snippet: string;
  /** The path itself must not be printed (it matched a leak term): every finding of the file shows `path#N`. */
  readonly withholdPath?: boolean;
  /** The line must not be printed (it matched a leak term): other rules' findings on it show no snippet. */
  readonly withholdLine?: boolean;
}

export interface Finding extends Hit {
  readonly rule: string;
  readonly path: string;
}

/**
 * A rule. `extensions` lists the file endings it reads (".ts", ".d.ts"); `"*"` reads every text file. `paths`,
 * when given, are globs over repo-relative paths and limit the rule to the files they match; its plant must match
 * them too. A rule without `reasons` allows no ledger rows. `scanBinary`, when present, also sees the raw bytes of
 * binary files.
 */
export interface Rule {
  readonly id: string;
  readonly extensions: readonly string[];
  /** Globs over repo-relative paths; when given, the rule reads only the files they match. */
  readonly paths?: readonly string[];
  readonly reasons?: readonly string[];
  /** One line: what to do instead. Shown when a file has more hits than its ledger row allows. */
  readonly hint?: string;
  scan(file: SourceFile): readonly Hit[];
  scanBinary?(path: string, bytes: Uint8Array): readonly Hit[];
}

/** A grandfathered count of hits. The ledger only shrinks: a fix lowers or deletes its row in the same change. */
export interface LedgerRow {
  readonly path: string;
  readonly rule: string;
  readonly count: number;
  readonly reason: string;
  /** The issue that drains the row. */
  readonly issue?: string;
  /** ISO date (YYYY-MM-DD) after which the row is a violation. */
  readonly due?: string;
}

export interface GuardConfig {
  /**
   * The repository root. runGuard needs it absolute; the keel-guard bin resolves a relative root against the
   * config file's folder.
   */
  root: string;
  /** Globs over repo-relative paths. */
  include: readonly string[];
  exclude?: readonly string[];
  /** `git`: tracked and untracked, not ignored. `glob`: the file system under root. */
  files: "git" | "glob";
  /** nulByteRule is always added. */
  rules: readonly Rule[];
  ledger?: readonly LedgerRow[];
  /** Fewest files the scan must see. */
  minFiles: number;
  /** One planted offender per rule id. nulByteRule brings its own. */
  plants: Readonly<Record<string, SourceFile>>;
  /** Extensions always treated as binary, without reading their bytes as text. */
  binaryExtensions?: readonly string[];
  /** Today as an ISO date; when given, a ledger row past its `due` date is a violation. */
  today?: string;
}

/** `transient`: the scan itself failed (read or parse); block, never store as a verdict. */
export interface GuardReport {
  scanned: number;
  findings: readonly Finding[];
  violations: readonly string[];
  transient: boolean;
}

export const NUL_BYTE_RULE_ID = "nul-byte";

/** Source and text extensions whose NULs are reported even when so many NULs make the file binary. */
const NUL_TEXT_EXTENSIONS: ReadonlySet<string> = new Set(
  [
    "ts",
    "tsx",
    "mts",
    "cts",
    "js",
    "mjs",
    "cjs",
    "jsx",
    "json",
    "md",
    "css",
    "html",
    "svg",
    "yaml",
    "yml",
    "sh",
    "txt",
    "ndjson",
    "jsonl",
    "py",
  ].map((ext) => `.${ext}`),
);

/**
 * A literal NUL in a text file. Such a file is treated as binary by grep and ripgrep, which then silently skip
 * it; the NUL is almost always a mistyped `\0` escape. A source or text file that the engine classes as binary
 * (many NULs, or invalid UTF-8) still has each NUL reported, by line. Not ledgerable.
 */
export const nulByteRule: Rule = {
  id: NUL_BYTE_RULE_ID,
  extensions: ["*"],
  hint: "Write the escape \\0 instead of a literal NUL byte.",
  scan(file) {
    return nulLines(file.text).map((line) => ({ line, snippet: "NUL byte" }));
  },
  scanBinary(path, bytes) {
    const lower = path.toLowerCase();
    const dot = lower.lastIndexOf(".");
    if (dot <= lower.lastIndexOf("/") + 1 || !NUL_TEXT_EXTENSIONS.has(lower.slice(dot))) return [];
    const hits: Hit[] = [];
    let line = 1;
    let reported = 0;
    for (const byte of bytes) {
      if (byte === 0x0a) line++;
      else if (byte === 0 && reported !== line) {
        hits.push({ line, snippet: "NUL byte" });
        reported = line;
      }
    }
    return hits;
  },
};

const NUL_PLANT: SourceFile = { path: "plant/nul.ts", text: "const a = 1;\0\n" };

/** One of the rule's extensions ends the path, or it lists "*". */
function readsType(rule: Rule, path: string): boolean {
  const lower = path.toLowerCase();
  return rule.extensions.some((ext) => ext === "*" || lower.endsWith(ext.toLowerCase()));
}

/** A rule reads a path when it reads the file type and, when it has `paths`, one of them matches. */
export function ruleApplies(rule: Rule, path: string): boolean {
  return readsType(rule, path) && (rule.paths === undefined || matchesAny(path, rule.paths));
}

const key = (path: string, rule: string): string => `${path}\0${rule}`;

interface FileInput {
  readonly path: string;
  /** 1-based position in the file listing; a withheld path prints as `path#<position>`. */
  readonly position: number;
  readonly text?: string;
  readonly bytes?: Uint8Array;
  /** A symbolic link, whose text is its target path: only rules that read every file ("*") see it. */
  readonly link?: boolean;
}

/** Shown instead of a snippet on a line that matched a leak term. */
const WITHHELD_LINE = "(line withheld)";

interface ScanOutcome {
  readonly findings: Finding[];
  readonly counts: Map<string, number>;
  readonly failures: GuardFailure[];
}

function scanAll(files: readonly FileInput[], rules: readonly Rule[]): ScanOutcome {
  const findings: Finding[] = [];
  const counts = new Map<string, number>();
  const failures: GuardFailure[] = [];
  for (const input of files) {
    const hits: { rule: string; hit: Hit }[] = [];
    for (const rule of rules) {
      if (!ruleApplies(rule, input.path)) continue;
      if (input.link === true && !rule.extensions.includes("*")) continue;
      const run = collectFailures((): readonly Hit[] => {
        if (input.text !== undefined) return rule.scan({ path: input.path, text: input.text });
        if (input.bytes !== undefined && rule.scanBinary !== undefined)
          return rule.scanBinary(input.path, input.bytes);
        return [];
      });
      failures.push(...run.failures);
      for (const hit of run.value) hits.push({ rule: rule.id, hit });
    }
    const withhold = hits.some(({ hit }) => hit.withholdPath === true);
    const label = withhold ? `path#${input.position}` : input.path;
    const withheldLines = new Set(
      hits
        .filter(({ hit }) => hit.withholdLine === true && hit.line > 0)
        .map(({ hit }) => hit.line),
    );
    for (const { rule, hit } of hits) {
      const hide = hit.withholdLine !== true && withheldLines.has(hit.line);
      findings.push({
        line: hit.line,
        snippet: hide ? WITHHELD_LINE : hit.snippet,
        rule,
        path: label,
      });
      counts.set(key(input.path, rule), (counts.get(key(input.path, rule)) ?? 0) + 1);
    }
  }
  return { findings, counts, failures };
}

/** True for a real calendar date written YYYY-MM-DD. */
function isIsoDate(text: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(text)) return false;
  const date = new Date(`${text}T00:00:00Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === text;
}

/** Every way the counts and the ledger disagree. Rows for paths outside `scope` are not checked for shrinking. */
export function ledgerViolations(o: {
  readonly counts: ReadonlyMap<string, number>;
  readonly ledger: readonly LedgerRow[];
  readonly rules: readonly Rule[];
  readonly labels?: ReadonlyMap<string, string>;
  readonly scope?: ReadonlySet<string>;
  readonly today?: string;
}): string[] {
  const out: string[] = [];
  const byId = new Map(o.rules.map((rule) => [rule.id, rule]));
  const rows = new Map<string, LedgerRow>();
  const label = (path: string): string => o.labels?.get(path) ?? path;
  const today = o.today !== undefined && isIsoDate(o.today) ? o.today : undefined;
  if (o.today !== undefined && today === undefined)
    out.push(`config: today "${o.today}" is not a date written YYYY-MM-DD`);
  for (const row of o.ledger) {
    const k = key(row.path, row.rule);
    const at = `ledger: ${label(row.path)} [${row.rule}]`;
    const rule = byId.get(row.rule);
    if (rows.has(k)) out.push(`${at} is a duplicate row`);
    rows.set(k, row);
    if (rule === undefined) out.push(`${at} names an unknown rule`);
    else if (rule.reasons === undefined || rule.reasons.length === 0)
      out.push(`${at}: the rule allows no ledger rows`);
    else if (!rule.reasons.includes(row.reason))
      out.push(`${at}: reason "${row.reason}" is not one of ${rule.reasons.join(", ")}`);
    if (!Number.isInteger(row.count) || row.count <= 0)
      out.push(`${at} has count ${row.count}; delete the row`);
    if (row.due !== undefined && !isIsoDate(row.due))
      out.push(`${at} has due "${row.due}", not a date written YYYY-MM-DD`);
    else if (row.due !== undefined && today !== undefined && row.due < today)
      out.push(
        `${at} was due ${row.due}; drain it${row.issue === undefined ? "" : ` (${row.issue})`}`,
      );
  }
  for (const [k, actual] of o.counts) {
    const [path = "", ruleId = ""] = k.split("\0");
    const allowed = rows.get(k)?.count ?? 0;
    if (actual > allowed) {
      const hint = byId.get(ruleId)?.hint;
      out.push(
        `${label(path)} [${ruleId}]: ${actual} hit(s), ledger allows ${allowed}.${hint === undefined ? "" : ` ${hint}`} Never add a ledger row for new code.`,
      );
    }
  }
  for (const [k, row] of rows) {
    if (o.scope !== undefined && !o.scope.has(row.path)) continue;
    const actual = o.counts.get(k) ?? 0;
    if (row.count > actual && row.count > 0) {
      out.push(
        `ledger: ${label(row.path)} [${row.rule}] says ${row.count} but the tree has ${actual}; the ledger only shrinks, so lower the row to ${actual}${actual === 0 ? " (delete it)" : ""}`,
      );
    }
  }
  return out;
}

function labelsOf(files: readonly FileInput[], findings: readonly Finding[]): Map<string, string> {
  const labels = new Map<string, string>();
  const used = new Set(findings.map((f) => f.path));
  for (const file of files) {
    const withheld = `path#${file.position}`;
    if (used.has(withheld)) labels.set(file.path, withheld);
  }
  return labels;
}

function failureLines(
  failures: readonly GuardFailure[],
  labels: ReadonlyMap<string, string>,
): string[] {
  return failures.map((f) => {
    const at = labels.get(f.path) ?? f.path;
    return `scan failed: ${f.kind} ${f.kind === "parse" && f.line > 0 ? `${at}:${f.line}` : at}`;
  });
}

function plantViolations(
  rules: readonly Rule[],
  plants: Readonly<Record<string, SourceFile>>,
): {
  violations: string[];
  failures: GuardFailure[];
} {
  const violations: string[] = [];
  const failures: GuardFailure[] = [];
  const ids = new Set(rules.map((rule) => rule.id));
  for (const id of Object.keys(plants)) {
    if (!ids.has(id)) violations.push(`plant: "${id}" names no configured rule`);
  }
  for (const rule of rules) {
    const plant = Object.hasOwn(plants, rule.id)
      ? plants[rule.id]
      : rule.id === NUL_BYTE_RULE_ID
        ? NUL_PLANT
        : undefined;
    if (plant === undefined) {
      violations.push(`plant: rule ${rule.id} has no planted offender`);
      continue;
    }
    if (!ruleApplies(rule, plant.path)) {
      violations.push(
        `plant: rule ${rule.id} does not read its plant's ${readsType(rule, plant.path) ? "path" : "file type"}`,
      );
      continue;
    }
    const run = collectFailures(() => rule.scan(plant));
    failures.push(...run.failures);
    if (run.value.length === 0)
      violations.push(`plant: rule ${rule.id} did not catch its planted offender`);
  }
  return { violations, failures };
}

function withNul(rules: readonly Rule[]): Rule[] {
  return rules.some((rule) => rule.id === NUL_BYTE_RULE_ID) ? [...rules] : [nulByteRule, ...rules];
}

const normalise = (path: string): string => path.split("\\").join("/");

// Globs match dotfiles like any other file: a segment that starts with a dot gets a marker in front of it, the
// same way in the path and the glob, so "**/*" covers ".github/workflows/ci.yml", ".github/**" still names that
// folder, and "**/*.env" covers "a/.env" (the star matches the marker).
const undot = (text: string): string => text.replace(/(^|\/)\./g, "$1\u0001.");

/** True when a repo-relative path matches one of the globs; dotfiles included. */
export function matchesAny(path: string, globs: readonly string[]): boolean {
  const plain = undot(path);
  return globs.some((glob) => matchesGlob(plain, undot(glob)));
}

/**
 * Every file and symbolic link under root, skipping .git and node_modules and pruning folders the exclude globs
 * cover. Links are listed, never followed.
 */
function walkFiles(root: string, exclude: readonly string[]): string[] {
  const out: string[] = [];
  const visit = (rel: string): void => {
    for (const entry of readdirSync(rel === "" ? root : join(root, rel), { withFileTypes: true })) {
      const path = rel === "" ? entry.name : `${rel}/${entry.name}`;
      if (entry.isDirectory()) {
        if (entry.name === ".git" || entry.name === "node_modules") continue;
        if (matchesAny(`${path}/\u0002`, exclude)) continue;
        visit(path);
      } else if (entry.isFile() || entry.isSymbolicLink()) out.push(path);
    }
  };
  visit("");
  return out;
}

interface Listed {
  readonly path: string;
  /** 1-based line in `git ls-files -co --exclude-standard` (git), or position among the files scanned (glob). */
  readonly position: number;
  readonly link: boolean;
}

/**
 * Repo-relative regular files and symbolic links, sorted, each with its position in the listing. Throws on a git
 * or file-system error; runGuard turns that into transient.
 */
function listFiles(config: GuardConfig): Listed[] {
  let paths: string[];
  if (config.files === "git") {
    paths = listWorkingPaths(config.root);
  } else {
    paths = walkFiles(config.root, config.exclude ?? []).toSorted();
  }
  const exclude = config.exclude ?? [];
  const seen = new Set<string>();
  const out: Listed[] = [];
  paths.forEach((path, index) => {
    // Nested repositories and worktrees are listed as directories ending in "/".
    if (path === "" || path.endsWith("/") || seen.has(path)) return;
    seen.add(path);
    if (!matchesAny(path, config.include) || matchesAny(path, exclude)) return;
    let link: boolean;
    try {
      // A tracked file deleted in the working tree is not there to scan; a symlink is read as its target path.
      const stat = lstatSync(join(config.root, path));
      if (!stat.isFile() && !stat.isSymbolicLink()) return;
      link = stat.isSymbolicLink();
    } catch {
      return;
    }
    // Git mode numbers the listing a reader can reproduce; glob mode numbers the sorted files actually scanned.
    out.push({ path, position: config.files === "git" ? index + 1 : out.length + 1, link });
  });
  return out.toSorted((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
}

/** Scans a whole tree. The report fails on any violation and is transient when the scan itself failed. */
export function runGuard(config: GuardConfig): GuardReport {
  const rules = withNul(config.rules);
  const violations: string[] = [];
  const failures: GuardFailure[] = [];
  const ids = rules.map((rule) => rule.id);
  for (const id of new Set(ids)) {
    if (ids.filter((other) => other === id).length > 1)
      violations.push(`config: rule id ${id} is used twice`);
  }

  const plants = plantViolations(rules, config.plants);
  violations.push(...plants.violations);
  failures.push(...plants.failures);

  let paths: Listed[];
  try {
    paths = listFiles(config);
  } catch {
    return {
      scanned: 0,
      findings: [],
      violations: [...violations, "scan failed: cannot list files"],
      transient: true,
    };
  }
  if (paths.length < config.minFiles) {
    violations.push(
      `scanned ${paths.length} file(s), expected at least ${config.minFiles}; a scan that sees nothing passes anything`,
    );
  }

  const binaryExtensions = (config.binaryExtensions ?? []).map((ext) => ext.toLowerCase());
  const inputs: FileInput[] = [];
  for (const { path, position, link } of paths) {
    let bytes: Uint8Array;
    try {
      if (link) {
        inputs.push({ path, position, link, text: readlinkSync(join(config.root, path)) });
        continue;
      }
      bytes = readFileSync(join(config.root, path));
    } catch {
      // The message names no path: a path can itself be a leak. The rules still see the path (empty bytes), so a
      // leaking one is withheld in the report.
      failures.push(GuardFailures.make("unreadable", "cannot read a file", { path }));
      inputs.push({ path, position, bytes: new Uint8Array() });
      continue;
    }
    const lower = path.toLowerCase();
    const binary = binaryExtensions.some((ext) => lower.endsWith(ext)) || isBinary(bytes);
    inputs.push(
      binary
        ? { path, position, bytes }
        : { path, position, text: new TextDecoder().decode(bytes) },
    );
  }

  const outcome = scanAll(inputs, rules);
  failures.push(...outcome.failures);
  const labels = labelsOf(inputs, outcome.findings);
  violations.push(
    ...ledgerViolations({
      counts: outcome.counts,
      ledger: config.ledger ?? [],
      rules,
      labels,
      ...(config.today === undefined ? {} : { today: config.today }),
    }),
    ...failureLines(failures, labels),
  );
  return {
    scanned: paths.length,
    findings: outcome.findings,
    violations,
    transient: failures.length > 0,
  };
}

/**
 * Scans in-memory files, for editor and agent hooks. `changed` limits the scan to those paths; ledger rows are
 * checked for shrinking only for the paths scanned. nulByteRule is always added. No plants and no file floor:
 * the caller holds the rules to their plants with `expectCaught`.
 */
export function scanSources(o: {
  files: ReadonlyMap<string, string>;
  rules: readonly Rule[];
  ledger?: readonly LedgerRow[];
  changed?: readonly string[];
  /** Today as an ISO date; when given, a ledger row past its `due` date is a violation. */
  today?: string;
}): GuardReport {
  const rules = withNul(o.rules);
  const changed = o.changed === undefined ? undefined : new Set(o.changed.map(normalise));
  const inputs: FileInput[] = [...o.files]
    .map(([path, text]) => ({ path: normalise(path), text }))
    .filter((file) => changed === undefined || changed.has(file.path))
    .toSorted((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0))
    .map((file, index) => ({ ...file, position: index + 1 }));
  const outcome = scanAll(inputs, rules);
  const labels = labelsOf(inputs, outcome.findings);
  const violations = [
    ...ledgerViolations({
      counts: outcome.counts,
      ledger: o.ledger ?? [],
      rules,
      labels,
      scope: new Set(inputs.map((file) => file.path)),
      ...(o.today === undefined ? {} : { today: o.today }),
    }),
    ...failureLines(outcome.failures, labels),
  ];
  return {
    scanned: inputs.length,
    findings: outcome.findings,
    violations,
    transient: outcome.failures.length > 0,
  };
}

/** Scans byte entries (tarball members, commit messages) with no ledger: every finding is a violation. Internal. */
export function scanEntries(
  entries: readonly { readonly path: string; readonly bytes: Uint8Array }[],
  rules: readonly Rule[],
): GuardReport {
  const inputs: FileInput[] = entries.map((e, index) =>
    isBinary(e.bytes)
      ? { path: e.path, position: index + 1, bytes: e.bytes }
      : { path: e.path, position: index + 1, text: new TextDecoder().decode(e.bytes) },
  );
  const outcome = scanAll(inputs, rules);
  const labels = labelsOf(inputs, outcome.findings);
  return {
    scanned: inputs.length,
    findings: outcome.findings,
    violations: [
      ...ledgerViolations({ counts: outcome.counts, ledger: [], rules, labels }),
      ...failureLines(outcome.failures, labels),
    ],
    transient: outcome.failures.length > 0,
  };
}
