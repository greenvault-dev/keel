// keel-guard [--config guard.config.ts] [--tarballs <dir>] [--commits <range>]
// Runs the guard configured in guard.config.ts (its default export is a GuardConfig). --tarballs scans every
// .tgz in a directory and --commits the commit messages of a range, both with the configured leak rule.
// Exit codes: 0 clean, 1 violations, 2 misconfigured or the scan itself failed.
import { readdirSync } from "node:fs";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { errorCode } from "@keel-kit/base";
import { type GuardConfig, type GuardReport, type Rule, runGuard } from "./engine.ts";
import {
  LEAK_RULE_ID,
  LEAK_TERMS_ENV,
  type LeakRule,
  scanCommitMessages,
  scanTarball,
} from "./leak.ts";

export const USAGE = `usage: keel-guard [--config guard.config.ts] [--tarballs <dir>] [--commits <range>]
  --config <file>    the guard config; its default export is a GuardConfig (default: guard.config.ts)
  --tarballs <dir>   also scan every .tgz in <dir> with the configured leak rule
  --commits <range>  also scan the commit messages of a revision range (a..b) with the configured leak rule
  --version          print the installed guards version
  -h, --help         print this help
exit codes: 0 clean, 1 violations, 2 misconfigured or the scan itself failed`;

const isLeakRule = (rule: Rule): rule is LeakRule =>
  rule.id === LEAK_RULE_ID && "terms" in rule && "exempt" in rule;

export const EXIT: { readonly clean: 0; readonly violations: 1; readonly misconfigured: 2 } = {
  clean: 0,
  violations: 1,
  misconfigured: 2,
};

export interface CliArgs {
  readonly config: string;
  readonly tarballs?: string;
  readonly commits?: string;
}

/** Parses the arguments; returns a short reason instead of throwing, so no value reaches an error message. */
export function parseCliArgs(
  argv: readonly string[],
): CliArgs | { readonly error: string } | { readonly help: true } {
  const values = new Map<string, string>();
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i] ?? "";
    if (arg === "--") continue; // pnpm forwards a literal "--"
    if (arg === "-h" || arg === "--help") return { help: true };
    if (arg !== "--config" && arg !== "--tarballs" && arg !== "--commits")
      return { error: "unknown argument" };
    const value = argv[++i];
    if (value === undefined || value.startsWith("-")) return { error: `${arg} needs a value` };
    values.set(arg, value);
  }
  const tarballs = values.get("--tarballs");
  const commits = values.get("--commits");
  return {
    config: values.get("--config") ?? "guard.config.ts",
    ...(tarballs === undefined ? {} : { tarballs }),
    ...(commits === undefined ? {} : { commits }),
  };
}

/** Error codes and messages that mean Node did not load the config as an ES module. */
const NOT_ESM_CODES: ReadonlySet<string> = new Set([
  "ERR_REQUIRE_ESM",
  "ERR_UNKNOWN_FILE_EXTENSION",
]);
// "does not provide an export named" comes from an ES module importing a local .ts file that Node read as CommonJS.
const NOT_ESM_MESSAGE =
  /outside a module|Unexpected token '?(?:export|import)\b|does not provide an export named/;

/**
 * The line printed when the config fails to load: the error's name, the first line of its message and its code,
 * plus a hint when Node read the config as CommonJS. The config's own errors reach the user this way, such as
 * `leak terms unusable: absent`; loadLeakTerms puts only the failure kind in its messages, never a term.
 */
export function loadFailureMessage(error: unknown): string {
  const prefix = "keel-guard: the config failed to load";
  if (!(error instanceof Error)) return `${prefix}: ${String(error).split("\n")[0] ?? ""}`;
  const code = errorCode(error);
  const first = error.message.split("\n")[0] ?? "";
  const coded = typeof code === "string" ? ` (${code})` : "";
  const notEsm =
    (typeof code === "string" && NOT_ESM_CODES.has(code)) ||
    (error instanceof SyntaxError && NOT_ESM_MESSAGE.test(first));
  const hint = notEsm
    ? '. The config and the local modules it imports load as ES modules: set "type": "module" in package.json, or name each of them .mts and pass --config guard.config.mts.'
    : "";
  return `${prefix}: ${error.name}: ${first}${coded}${hint}`;
}

function isGuardConfig(value: unknown): value is GuardConfig {
  if (typeof value !== "object" || value === null) return false;
  return (
    typeof Reflect.get(value, "root") === "string" &&
    Array.isArray(Reflect.get(value, "include")) &&
    Array.isArray(Reflect.get(value, "rules")) &&
    typeof Reflect.get(value, "minFiles") === "number" &&
    typeof Reflect.get(value, "plants") === "object"
  );
}

function print(label: string, report: GuardReport): void {
  for (const f of report.findings) console.log(`${f.path}:${f.line} ${f.rule} ${f.snippet}`);
  for (const v of report.violations) console.error(v);
  const state = report.transient
    ? "scan failed"
    : report.violations.length === 0
      ? "clean"
      : "violations";
  console.log(
    `keel-guard ${label}: ${state}; ${report.scanned} scanned, ${report.findings.length} finding(s), ${report.violations.length} violation(s)`,
  );
}

export async function main(argv: readonly string[]): Promise<number> {
  const args = parseCliArgs(argv);
  if ("help" in args) {
    console.log(USAGE);
    return EXIT.clean;
  }
  if ("error" in args) {
    console.error(`keel-guard: ${args.error}\n${USAGE}`);
    return EXIT.misconfigured;
  }
  const configPath = resolve(args.config);
  let config: GuardConfig;
  try {
    const loaded: unknown = await import(pathToFileURL(configPath).href);
    const value: unknown =
      typeof loaded === "object" && loaded !== null ? Reflect.get(loaded, "default") : undefined;
    if (!isGuardConfig(value)) {
      console.error("keel-guard: the config's default export is not a GuardConfig");
      return EXIT.misconfigured;
    }
    config = value;
  } catch (error) {
    console.error(loadFailureMessage(error));
    return EXIT.misconfigured;
  } finally {
    delete process.env[LEAK_TERMS_ENV]; // nothing spawned from here on inherits the terms
  }
  const root = isAbsolute(config.root) ? config.root : resolve(dirname(configPath), config.root);
  const today = config.today ?? new Date().toISOString().slice(0, 10);
  const reports: [string, GuardReport][] = [["tree", runGuard({ ...config, root, today })]];

  if (args.tarballs !== undefined || args.commits !== undefined) {
    const leak = config.rules.find(isLeakRule);
    if (leak === undefined) {
      console.error("keel-guard: --tarballs and --commits need a leakRule in the config");
      return EXIT.misconfigured;
    }
    const o = { exempt: leak.exempt };
    if (args.tarballs !== undefined) {
      let names: string[];
      try {
        names = readdirSync(args.tarballs)
          .filter((n) => n.endsWith(".tgz"))
          .toSorted();
      } catch {
        console.error("keel-guard: cannot read the --tarballs directory");
        return EXIT.misconfigured;
      }
      if (names.length === 0) {
        console.error(
          "keel-guard: no .tgz files to scan; a scan that sees nothing passes anything",
        );
        return EXIT.misconfigured;
      }
      for (const name of names)
        reports.push([
          `tarball ${name}`,
          await scanTarball(join(args.tarballs, name), leak.terms, o),
        ]);
    }
    if (args.commits !== undefined)
      reports.push(["commits", scanCommitMessages(root, args.commits, leak.terms, o)]);
  }

  for (const [label, report] of reports) print(label, report);
  if (reports.some(([, r]) => r.transient)) return EXIT.misconfigured;
  return reports.some(([, r]) => r.violations.length > 0) ? EXIT.violations : EXIT.clean;
}
