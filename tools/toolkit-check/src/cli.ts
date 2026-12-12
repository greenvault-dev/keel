// pnpm check:toolkit [--root <dir>] [--base <ref>] [--packed-dir <dir>] [--registry <url>] [--check <id>]...
// Packs every published workspace package into a temp folder when a selected check reads tarballs (unless
// --packed-dir names tarballs already packed), then runs checkToolkit. A failed pack shows pnpm's own error; the
// checks that need no tarball still run and report. Exit codes: 0 clean, 1 findings, 2 not judged (a failed
// pack included) or a usage error.
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { errorCode } from "@keel-kit/base";
import { runChecks, TARBALL_CHECKS } from "./check.ts";
import { DEFAULT_REGISTRY, npmRegistry, type RegistryFetch } from "./registry.ts";
import { TOOLKIT_CHECKS, type ToolkitCheckId } from "./vocabulary.ts";
import { loadWorkspace, type Workspace } from "./workspace.ts";

const CHECK_LIST = TOOLKIT_CHECKS.join(", ");

export const USAGE: string = `usage: pnpm check:toolkit [--root <dir>] [--base <ref>] [--packed-dir <dir>] [--registry <url>] [--check <id>]...
  run it from the workspace root (from a package folder: pnpm -w check:toolkit)
  --root <dir>        the keel workspace (default: the current directory)
  --base <ref>        the git ref changes are measured from (default: the merge base with origin/main, else
                      with main, else HEAD^1)
  --packed-dir <dir>  tarballs packed already; without it every published package is packed into a temp folder
                      when a selected check reads tarballs (packed-exports, files, api-diff)
  --registry <url>    the http(s) registry api-diff reads (default: ${DEFAULT_REGISTRY})
  --check <id>        run only this check; repeatable (default: every check). The checks:
                      ${CHECK_LIST}
  -h, --help          print this help
exit codes: 0 clean, 1 findings, 2 not judged (a failed pack included) or a usage error`;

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

const isHttpUrl = (value: string): boolean => {
  if (!URL.canParse(value)) return false;
  const { protocol } = new URL(value);
  return protocol === "http:" || protocol === "https:";
};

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
      if (!isCheck(value)) return { error: `unknown check ${value}; the checks are ${CHECK_LIST}` };
      checks.push(value);
    } else if (arg === "--registry" && !isHttpUrl(value)) {
      return { error: `--registry needs an http or https URL, got ${value}` };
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
  const run = spawnSync("git", [...args], {
    cwd: root,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "ignore"],
  });
  return run.status === 0 ? run.stdout.trim() : undefined;
}

/** The ref changes are measured from, and how it was chosen. */
export interface BaseRef {
  readonly ref: string;
  readonly source: string;
}

/** The merge base with origin/main or main when one resolves, else HEAD^1 (CI's merge or squash commit). */
export function defaultBase(root: string): BaseRef {
  for (const ref of ["origin/main", "main"]) {
    if (git(root, ["rev-parse", "--verify", "--quiet", `${ref}^{commit}`]) === undefined) continue;
    const base = git(root, ["merge-base", "HEAD", ref]);
    if (base !== undefined && base !== "")
      return { ref: base, source: `the merge base with ${ref}` };
  }
  return { ref: "HEAD^1", source: "no origin/main or main resolves" };
}

/** Packs the named packages of the workspace at `root` into `dir`; undefined when it worked, else why not. */
export type PackPackages = (
  root: string,
  names: readonly string[],
  dir: string,
) => string | undefined;

export interface CliDeps {
  /** The fetch api-diff's registry read uses. */
  readonly fetch: RegistryFetch;
  /** Default: `pnpm pack` (packWithPnpm). */
  readonly pack?: PackPackages;
}

/** The last lines of pnpm's output, where its error stands. */
const tail = (text: string): string => text.trim().split("\n").slice(-20).join("\n");

/** Packs the named packages into `dir` with `pnpm pack`; on failure, pnpm's own output. */
export function packWithPnpm(
  root: string,
  names: readonly string[],
  dir: string,
): string | undefined {
  if (names.length === 0) return undefined;
  const run = spawnSync(
    "pnpm",
    ["-r", ...names.flatMap((n) => ["--filter", n]), "pack", "--pack-destination", dir],
    { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] },
  );
  if (run.error !== undefined)
    return `cannot run pnpm (${errorCode(run.error) ?? run.error.message})`;
  if (run.status === 0) return undefined;
  const output = tail([run.stderr, run.stdout].filter((t) => t.trim() !== "").join("\n"));
  return `pnpm pack exited with ${run.status ?? run.signal ?? "no status"}${output === "" ? "" : `:\n${output}`}`;
}

/** Published packages that list dist but have none on disk: a failed pack may come from a missing build. */
function unbuilt(ws: Workspace): string[] {
  return ws.packages
    .filter(
      (p) =>
        !p.private &&
        (p.json.files ?? []).some((f) => f.replace(/^\.\//, "").replace(/\/+$/, "") === "dist") &&
        !existsSync(join(ws.root, p.dir, "dist")),
    )
    .map((p) => p.json.name);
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
  const selected = args.checks ?? TOOLKIT_CHECKS;
  const tarballChecks = selected.filter((c) => TARBALL_CHECKS.includes(c));
  let packedDir = args.packedDir === undefined ? undefined : resolve(args.packedDir);
  let packFailure: string | undefined;
  let scratch: string | undefined;
  try {
    if (packedDir === undefined && tarballChecks.length > 0) {
      const ws = loadWorkspace(root);
      if (!ws.ok) {
        console.error(`toolkit-check: not judged: ${ws.error.message}`);
        return EXIT.notJudged;
      }
      scratch = mkdtempSync(join(tmpdir(), "toolkit-check-pack-"));
      const failed = (deps.pack ?? packWithPnpm)(
        root,
        ws.value.packages.filter((p) => !p.private).map((p) => p.json.name),
        scratch,
      );
      if (failed === undefined) packedDir = scratch;
      else {
        const missing = unbuilt(ws.value);
        packFailure =
          missing.length === 0
            ? failed
            : `${failed}\n${missing.join(", ")} ${missing.length > 1 ? "have" : "has"} no dist folder: run the build first (pnpm build), then pnpm check:toolkit`;
      }
    }
    const base: BaseRef =
      args.base === undefined ? defaultBase(root) : { ref: args.base, source: "--base" };
    const result = await runChecks(root, {
      base: base.ref,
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
    if (packFailure !== undefined) {
      if (findings.length > 0) console.error(`toolkit check: ${findings.length} finding(s)`);
      console.error(
        `toolkit-check: not judged: packing failed, so ${tarballChecks.join(", ")} could not read the tarballs (what needs no tarball ran above): ${packFailure}`,
      );
      return EXIT.notJudged;
    }
    if (findings.length > 0) {
      console.error(`toolkit check: ${findings.length} finding(s)`);
      return EXIT.findings;
    }
    console.log(`toolkit check: ${ran} check(s) clean against ${base.ref} (${base.source})`);
    return EXIT.clean;
  } finally {
    if (scratch !== undefined) rmSync(scratch, { recursive: true, force: true });
  }
}
