// pnpm check:toolkit [--root <dir>] [--base <ref>] [--packed-dir <dir>] [--registry <url>] [--check <id>]...
// Packs every published workspace package into a temp folder (unless --packed-dir names tarballs already
// packed), then runs checkToolkit. Exit codes: 0 clean, 1 findings, 2 not judged or a usage error.
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { checkToolkit } from "./check.ts";
import { DEFAULT_REGISTRY, npmRegistry, type RegistryFetch } from "./registry.ts";
import { TOOLKIT_CHECKS, type ToolkitCheckId } from "./vocabulary.ts";
import { loadWorkspace } from "./workspace.ts";

export const USAGE: string = `usage: pnpm check:toolkit [--root <dir>] [--base <ref>] [--packed-dir <dir>] [--registry <url>] [--check <id>]...
  --root <dir>        the keel workspace (default: the current directory)
  --base <ref>        the git ref changes are measured from (default: the merge base with origin/main,
                      else HEAD^1)
  --packed-dir <dir>  tarballs packed already; without it every published package is packed into a temp folder
  --registry <url>    the registry api-diff reads (default: ${DEFAULT_REGISTRY})
  --check <id>        run only this check; repeatable (default: every check)
  -h, --help          print this help
exit codes: 0 clean, 1 findings, 2 not judged or a usage error`;

export const EXIT: { readonly clean: 0; readonly findings: 1; readonly notJudged: 2 } = {
  clean: 0,
  findings: 1,
  notJudged: 2,
};

export interface CliArgs {
  readonly root: string;
  readonly base?: string;
  readonly packedDir?: string;
  readonly registry: string;
  readonly checks?: readonly ToolkitCheckId[];
}

const isCheck = (value: string): value is ToolkitCheckId =>
  (TOOLKIT_CHECKS as readonly string[]).includes(value);

const VALUE_FLAGS: ReadonlySet<string> = new Set([
  "--root",
  "--base",
  "--packed-dir",
  "--registry",
  "--check",
]);

/** Parses the arguments; a short reason instead of a throw. */
export function parseCliArgs(
  argv: readonly string[],
): CliArgs | { readonly error: string } | { readonly help: true } {
  const values = new Map<string, string>();
  const checks: ToolkitCheckId[] = [];
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i] ?? "";
    if (arg === "--") continue; // pnpm forwards a literal "--"
    if (arg === "-h" || arg === "--help") return { help: true };
    if (!VALUE_FLAGS.has(arg)) return { error: `unknown argument ${arg}` };
    const value = argv[++i];
    if (value === undefined || value.startsWith("-")) return { error: `${arg} needs a value` };
    if (arg === "--check") {
      if (!isCheck(value)) return { error: `unknown check ${value}` };
      checks.push(value);
    } else values.set(arg, value);
  }
  const base = values.get("--base");
  const packedDir = values.get("--packed-dir");
  return {
    root: values.get("--root") ?? ".",
    registry: values.get("--registry") ?? DEFAULT_REGISTRY,
    ...(base === undefined ? {} : { base }),
    ...(packedDir === undefined ? {} : { packedDir }),
    ...(checks.length === 0 ? {} : { checks }),
  };
}

function git(root: string, args: readonly string[]): string | undefined {
  try {
    return execFileSync("git", [...args], {
      cwd: root,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
  } catch {
    return undefined;
  }
}

/** The merge base with origin/main or main when one resolves, else HEAD^1 (CI's merge or squash commit). */
export function defaultBase(root: string): string {
  for (const ref of ["origin/main", "main"]) {
    if (git(root, ["rev-parse", "--verify", "--quiet", `${ref}^{commit}`]) === undefined) continue;
    const base = git(root, ["merge-base", "HEAD", ref]);
    if (base !== undefined && base !== "") return base;
  }
  return "HEAD^1";
}

export interface CliDeps {
  /** The fetch api-diff's registry read uses. */
  readonly fetch: RegistryFetch;
}

/** Packs the published packages into `dir`; a reason on failure. */
function pack(root: string, names: readonly string[], dir: string): string | undefined {
  if (names.length === 0) return undefined;
  try {
    execFileSync(
      "pnpm",
      ["-r", ...names.flatMap((n) => ["--filter", n]), "pack", "--pack-destination", dir],
      { cwd: root, stdio: ["ignore", "ignore", "pipe"] },
    );
    return undefined;
  } catch {
    return "pnpm pack failed; run the build first (pnpm build), then pnpm check:toolkit";
  }
}

export async function main(argv: readonly string[], deps: CliDeps): Promise<number> {
  const args = parseCliArgs(argv);
  if ("help" in args) {
    console.log(USAGE);
    return EXIT.clean;
  }
  if ("error" in args) {
    console.error(`toolkit-check: ${args.error}\n${USAGE}`);
    return EXIT.notJudged;
  }
  const root = resolve(args.root);
  let packedDir = args.packedDir === undefined ? undefined : resolve(args.packedDir);
  let scratch: string | undefined;
  try {
    if (packedDir === undefined) {
      const ws = loadWorkspace(root);
      if (!ws.ok) {
        console.error(`toolkit-check: not judged: ${ws.error.message}`);
        return EXIT.notJudged;
      }
      scratch = mkdtempSync(join(tmpdir(), "toolkit-check-pack-"));
      packedDir = scratch;
      const failed = pack(
        root,
        ws.value.packages.filter((p) => !p.private).map((p) => p.json.name),
        scratch,
      );
      if (failed !== undefined) {
        console.error(`toolkit-check: not judged: ${failed}`);
        return EXIT.notJudged;
      }
    }
    const base = args.base ?? defaultBase(root);
    const result = await checkToolkit(root, {
      base,
      packedDir,
      registry: npmRegistry({ fetch: deps.fetch, url: args.registry }),
      ...(args.checks === undefined ? {} : { checks: args.checks }),
    });
    if (!result.ok) {
      const e = result.error;
      const detail = e.kind === "invalid" ? `: ${e.issues.slice(0, 5).join("; ")}` : "";
      console.error(`toolkit-check: not judged: ${e.message}${detail}`);
      return EXIT.notJudged;
    }
    const { findings, notes, examined } = result.value;
    for (const n of notes) console.log(`note: ${n.where}: ${n.check}: ${n.message}`);
    for (const f of findings) console.error(`${f.where}: ${f.check}: ${f.message}`);
    const ran = Object.keys(examined).length;
    if (findings.length > 0) {
      console.error(`toolkit check: ${findings.length} finding(s)`);
      return EXIT.findings;
    }
    console.log(`toolkit check: ${ran} check(s) clean against ${base}`);
    return EXIT.clean;
  } finally {
    if (scratch !== undefined) rmSync(scratch, { recursive: true, force: true });
  }
}
