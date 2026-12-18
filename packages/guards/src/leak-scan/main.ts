#!/usr/bin/env node
// The leak scan's command line: `keel-leak-scan`, or `node <this file>` from a checkout before any install. This
// folder imports only node: built-ins and its own files, and uses erasable syntax only, so Node runs it from source
// with no dependencies and no build. Usage and contract: see HELP.
import { readFileSync, realpathSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { type EventInputs, eventInputs } from "./event.ts";
import { type CommitSelection, rangeEnds } from "./git.ts";
import { type RunFailure, runScan, scanText } from "./scan.ts";
import {
  LEAK_TERMS_ENV,
  MIN_TERM_LENGTH,
  readLeakTerms,
  TERMS_HEADER,
  type TermsFailure,
} from "./terms.ts";
import { printVersion } from "./version.ts";

export const EXIT: { readonly clean: 0; readonly hit: 1; readonly misconfigured: 2 } = {
  clean: 0,
  hit: 1,
  misconfigured: 2,
};

export const DEFAULT_MIN_TERMS = 1;

export const HELP: string = `leak-scan: scan a git repository for leak terms and generic leaks.

Usage: keel-leak-scan [options]   (from a checkout, before any install: node <folder>/main.ts [options])

Options:
  --root <dir>              repository to scan (default: the current directory)
  --rev <commit>            scan the tree of <commit> instead of the working tree
  --range <a..b>            also scan the commit messages in this revision range: two revisions joined by
                            ".." or "...", both named (a revision alone is refused)
  --since-remotes <commit>  also scan the messages of commits reachable from <commit> and on no remote
                            (a pre-push hook pushing a new branch)
  --terms-optional          if ${LEAK_TERMS_ENV} is absent, run the public generic rules only and say so
                            (pull requests from forks, which receive no secrets)
  --min-terms <n>           fewest terms the value must hold, every class counted (default ${DEFAULT_MIN_TERMS})
  --min-files <n>           fewest tracked files the scan must see (default 1)
  --version                 print the installed guards version
  --help                    print this text

Environment:
  ${LEAK_TERMS_ENV}           one base64 line of UTF-8 text: "${TERMS_HEADER}", then one term per line as
                            "b <brand>" (case-insensitive substring, never exempt), "v <vocabulary>" (token
                            prefix after normalisation) or "t <token>" (whole token, the only class allowed
                            under ${MIN_TERM_LENGTH} characters), then "end <n>" with the number of terms
  GITHUB_EVENT_NAME         pull_request: scans base.sha..head.sha and the title, body and head branch
  GITHUB_EVENT_PATH         merge_group: scans base_sha..head_sha. --range or --since-remotes wins.

Generic rules, always on: home-path (/Users/<name>, /home/<name>, C:\\Users\\<name>; placeholders such as
<name>, $HOME and runner are allowed), email (example.com/.org/.net, users.noreply.github.com and git@ SSH
remotes are allowed), private-key, credential (GitHub, GitLab, npm, AWS access key id, Slack, Stripe live,
Google API, Anthropic and OpenAI key shapes). A line with a comment "// leak-ok: <reason>" (also #, /* or <!--)
outside any string, template or regex literal is exempt from vocabulary, token, home-path and email; never from
brand, private-key, credential or nul. The words in a string exempt nothing, and "#" counts only at the start
of a line or after a space.

Output: "<location>:<line> <rule-class>" per finding, never the matched text. A path that itself matches is
shown as path#N, its 1-based position in \`git ls-files\` (with --rev: \`git ls-tree -r --name-only <rev>\`);
find it with \`git ls-files | sed -n Np\`. Line 0 is the path itself or a binary file. An unusable
${LEAK_TERMS_ENV} is named by its failure kind (absent, unreadable, not_base64, not_utf8, header, end_line,
count, bad_line, short_term, below_minimum or self_check) and what is wrong, with a line number of the
decoded value (the header is line 1) or a count where one applies, never a term. A missing --root, a
directory outside any git repository and a revision the repository does not have are each named with the
flag that gave them.

Exit codes: 0 clean, 1 hit, 2 misconfigured or the scan itself failed.
`;

export interface Args {
  readonly root: string;
  readonly rev: string | undefined;
  readonly commits: CommitSelection | undefined;
  readonly optional: boolean;
  readonly minTerms: number;
  readonly minFiles: number;
  readonly help: boolean;
}

const VALUE_FLAGS: ReadonlySet<string> = new Set([
  "--root",
  "--rev",
  "--range",
  "--since-remotes",
  "--min-terms",
  "--min-files",
]);
const BOOLEAN_FLAGS: ReadonlySet<string> = new Set(["--terms-optional", "--help", "-h"]);

/** Returns a short reason instead of throwing, so no argument value reaches an error message. */
export function parseArgs(argv: readonly string[]): Args | { readonly error: string } {
  const values = new Map<string, string>();
  const flags = new Set<string>();
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i] ?? "";
    if (arg === "--") continue; // pnpm forwards a literal "--"
    if (BOOLEAN_FLAGS.has(arg)) {
      flags.add(arg);
    } else if (VALUE_FLAGS.has(arg)) {
      const value = argv[++i];
      if (value === undefined || value.startsWith("-")) return { error: `${arg} needs a value` };
      values.set(arg, value);
    } else {
      return { error: "unknown argument (see --help)" };
    }
  }
  const count = (name: string, fallback: number): number | undefined => {
    const raw = values.get(name);
    if (raw === undefined) return fallback;
    return /^\d+$/.test(raw) ? Number(raw) : undefined;
  };
  const minTerms = count("--min-terms", DEFAULT_MIN_TERMS);
  const minFiles = count("--min-files", 1);
  if (minTerms === undefined || minFiles === undefined)
    return { error: "--min-terms and --min-files take whole numbers" };
  const range = values.get("--range");
  if (range !== undefined && rangeEnds(range) === undefined)
    return { error: "--range takes two revisions joined by .. or ... (see --help)" };
  const sinceRemotes = values.get("--since-remotes");
  if (range !== undefined && sinceRemotes !== undefined)
    return { error: "--range and --since-remotes exclude each other" };
  const commits: CommitSelection | undefined =
    range !== undefined
      ? { kind: "range", range }
      : sinceRemotes !== undefined
        ? { kind: "since-remotes", rev: sinceRemotes }
        : undefined;
  return {
    root: values.get("--root") ?? process.cwd(),
    rev: values.get("--rev"),
    commits,
    optional: flags.has("--terms-optional"),
    minTerms,
    minFiles,
    help: flags.has("--help") || flags.has("-h"),
  };
}

/** The event's inputs, from GITHUB_EVENT_NAME and the payload at GITHUB_EVENT_PATH; undefined when unusable. */
function readEvent(): EventInputs | undefined {
  const eventPath = process.env["GITHUB_EVENT_PATH"];
  if (eventPath === undefined) return { meta: {} };
  try {
    const payload: unknown = JSON.parse(readFileSync(eventPath, "utf8"));
    const inputs = eventInputs(process.env["GITHUB_EVENT_NAME"], payload);
    return typeof inputs === "string" ? undefined : inputs;
  } catch {
    return undefined;
  }
}

/** What is wrong with the terms value: the kind, then a message that names a line or a count, never a term. */
function termsProblem(failure: TermsFailure, minTerms: number): string {
  switch (failure.kind) {
    case "absent":
      return `${LEAK_TERMS_ENV} unusable: absent: the variable is not set or is empty (--terms-optional runs the generic rules only)`;
    case "below_minimum":
      return `${LEAK_TERMS_ENV} unusable: below_minimum: it holds ${failure.found} term(s), and --min-terms asks for at least ${minTerms}`;
    case "self_check":
      return `self-check failed for ${failure.classes.join(", ")}`;
    default:
      return `${LEAK_TERMS_ENV} unusable: ${failure.kind}: ${failure.message}`;
  }
}

const SCAN_PROBLEMS: Readonly<Record<Exclude<RunFailure, "unknown_commits">, string>> = {
  no_root: "--root does not name a directory",
  not_a_repository:
    "the directory to scan (--root, or the current directory) is not inside a git repository",
  unknown_rev: "--rev names no commit in this repository",
  bad_range: "the event's commit range is not two revisions joined by .. or ...",
  unreadable: "the scan itself failed: git could not list or read the repository",
};

/** The scan's own failure in plain words, naming the flag or the event that gave the value, never the value. */
function scanProblem(failure: RunFailure, commits: CommitSelection | undefined): string {
  if (failure !== "unknown_commits") return SCAN_PROBLEMS[failure];
  if (commits?.kind === "range") return "--range names a revision this repository does not have";
  if (commits?.kind === "since-remotes")
    return "--since-remotes names no commit in this repository";
  return "the event's commit range names a commit this clone does not have (fetch more history)";
}

export function main(argv: readonly string[]): number {
  const raw = process.env[LEAK_TERMS_ENV];
  delete process.env[LEAK_TERMS_ENV]; // nothing spawned from here on inherits the terms
  if (argv.length === 1 && argv[0] === "--version") return printVersion();
  const args = parseArgs(argv);
  if ("error" in args) {
    console.error(`leak-scan: ${args.error}`);
    return EXIT.misconfigured;
  }
  if (args.help) {
    console.log(HELP);
    return EXIT.clean;
  }
  const loaded = readLeakTerms({ env: raw }, { required: !args.optional, minTerms: args.minTerms });
  if (!loaded.ok) {
    console.error(`leak-scan: ${termsProblem(loaded.failure, args.minTerms)}`);
    return EXIT.misconfigured;
  }
  // The NUL class is the scan's own, so its plant is checked here.
  if (!scanText("plant", "a\0b", loaded.terms).some((finding) => finding.rule === "nul")) {
    console.error("leak-scan: self-check failed for nul");
    return EXIT.misconfigured;
  }
  const event = readEvent();
  if (event === undefined) {
    console.error("leak-scan: event payload unusable");
    return EXIT.misconfigured;
  }
  const commits: CommitSelection | undefined =
    args.commits ?? (event.range === undefined ? undefined : { kind: "range", range: event.range });
  const outcome = runScan({
    root: args.root,
    terms: loaded.terms,
    meta: event.meta,
    ...(args.rev === undefined ? {} : { rev: args.rev }),
    ...(commits === undefined ? {} : { commits }),
  });
  if (!outcome.ok) {
    console.error(`leak-scan: ${scanProblem(outcome.failure, args.commits)}`);
    return EXIT.misconfigured;
  }
  const report = outcome.report;
  if (report.scanned < args.minFiles) {
    console.error(
      `leak-scan: only ${report.scanned} files, expected at least ${args.minFiles} (only tracked files are scanned)`,
    );
    return EXIT.misconfigured;
  }
  const rules = loaded.present ? "generic and terms" : "generic only (leak terms not loaded)";
  const scope = `${report.scanned} files${commits === undefined ? "" : ", commit messages"}${
    Object.keys(event.meta).length > 0 ? ", pull-request metadata" : ""
  }; rules: ${rules}`;
  if (report.findings.length === 0) {
    console.log(`leak-scan: clean, ${scope}`);
    return EXIT.clean;
  }
  for (const finding of report.findings)
    console.log(`${finding.where}:${finding.line} ${finding.rule}`);
  const withheld = report.withheld > 0 ? `, ${report.withheld} path(s) withheld` : "";
  console.log(
    `leak-scan: ${report.findings.length} finding(s)${withheld}; text not shown; ${scope}`,
  );
  return EXIT.hit;
}

function invokedDirectly(): boolean {
  const script = process.argv[1];
  if (script === undefined) return false;
  try {
    return realpathSync(script) === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
}

if (invokedDirectly()) {
  try {
    process.exitCode = main(process.argv.slice(2));
  } catch {
    console.error("leak-scan: the scan itself failed");
    process.exitCode = EXIT.misconfigured;
  }
}
