// The bin's command line. Internal: runGated is the public entry and turns a refusal into exit 2.
import { isPlainName } from "@keel-kit/base";

/** The pool every repository on the machine shares. */
export const GLOBAL_POOL = "global";

export const USAGE = `usage: keel-test-gate [--pool <name> | --pool global] [--keep-dashes] [--] <command> [args...]
  Runs <command> under a lock shared by every clone and worktree of this repository on the machine,
  or under a named lock (--pool <name>), or one lock for the whole machine (--pool global).
  Inside a gated run the command runs at once, without the lock. Every standalone "--" after the
  gate's own options is dropped, so "pnpm run test -- <filter>" reaches the command; with
  --keep-dashes the command gets its arguments as written, "--" included.
  Locks live in $KEEL_STATE_HOME/test-gate (default ~/.local/state/keel/test-gate).`;

/** What the command line asks for. */
export type GateArgs =
  | {
      readonly kind: "run";
      readonly pool?: string;
      readonly keepDashes?: true;
      readonly command: string;
      readonly args: string[];
    }
  | { readonly kind: "help" }
  | { readonly kind: "usage"; readonly message: string };

/**
 * The gate's own options run up to the first `--` or the first argument that is not an option; the rest is
 * the command. Every standalone `--` in the command is dropped: a package manager forwards one literally
 * (`pnpm run test -- a` arrives as `... -- a`), and the wrapped command must see `a` as an argument.
 * `--keep-dashes` keeps them, for a command that needs a literal `--` (`git diff -- path`, `node s.js -- -x`).
 */
export function parseGateArgs(argv: readonly string[]): GateArgs {
  let pool: string | undefined;
  let keepDashes = false;
  let i = 0;
  for (; i < argv.length; i++) {
    const a = argv[i] ?? "";
    if (a === "--") {
      i++;
      break;
    }
    if (a === "-h" || a === "--help") return { kind: "help" };
    if (a === "--keep-dashes") {
      keepDashes = true;
      continue;
    }
    if (a === "--pool" || a.startsWith("--pool=")) {
      const value = a === "--pool" ? argv[++i] : a.slice("--pool=".length);
      if (value === undefined || value === "") return usage("--pool needs a name");
      if (!isPlainName(value)) {
        return usage(
          `--pool takes one name of letters, digits, '.', '-' and '_', at most 64 characters`,
        );
      }
      if (pool !== undefined) return usage("--pool is given twice");
      pool = value;
      continue;
    }
    if (a.startsWith("-")) return usage(`unknown option ${a}`);
    break;
  }
  const rest = argv.slice(i);
  const [command, ...args] = keepDashes ? rest : rest.filter((a) => a !== "--");
  if (command === undefined || command === "") return usage("no command to run");
  return {
    kind: "run",
    ...(pool === undefined ? {} : { pool }),
    ...(keepDashes ? { keepDashes: true as const } : {}),
    command,
    args,
  };
}

function usage(message: string): GateArgs {
  return { kind: "usage", message };
}
