// The bin's command line. Its options end at the first `--` or the first argument that is not an option.
import { parseArgs } from "node:util";

export const DEFAULT_SIZE = "standard-8";
export const DEFAULT_IMAGE = "ubuntu-noble";
export const DEFAULT_HOURS = 2;
const MAX_HOURS = 24;

export const USAGE: string = `usage: keel-burst [options] [--] <command> [args...]   run it on a rented machine
       keel-burst --build-image <name> --script <file>   save a prepared machine image
       keel-burst --list | --sweep                 show machines | delete expired ones
options:
  --size <size>       machine size (default ${DEFAULT_SIZE}, KEEL_BURST_SIZE)
  --image <image>     what it boots from (default ${DEFAULT_IMAGE}, KEEL_BURST_IMAGE)
  --location <place>  where it runs (KEEL_BURST_LOCATION)
  --hours <n>         the longest it may live (default ${String(DEFAULT_HOURS)}, at most ${String(MAX_HOURS)})
  --setup <command>   runs before the command instead of installing from the lockfiles; "" for nothing
UBI_TOKEN holds the Ubicloud project's personal access token and UBI_PROJECT its id (pj...). Shell syntax needs a shell: keel-burst bash -c '...'
Exit codes: the command's own; 124 time over, 125 the command did not run, 2 usage error, 128 + n stopped by signal n.
--build-image runs on a small machine of its own size and starts from ${DEFAULT_IMAGE} unless --image is given.`;

export interface Common {
  readonly size: string;
  readonly image: string;
  readonly location: string | undefined;
  readonly lifeMs: number;
}
export type Parsed =
  | { readonly kind: "help" }
  | { readonly kind: "usage"; readonly message: string }
  | { readonly kind: "list"; readonly common: Common }
  | { readonly kind: "sweep"; readonly common: Common }
  | {
      readonly kind: "image";
      readonly common: Common;
      readonly name: string;
      readonly script: string;
    }
  | {
      readonly kind: "run";
      readonly common: Common;
      readonly command: readonly [string, ...string[]];
      readonly setup: string | undefined;
    };

const VALUED = ["size", "image", "location", "hours", "setup", "build-image", "script"] as const;

const usage = (message: string): Parsed => ({ kind: "usage", message });

export function parseBurstArgs(
  argv: readonly string[],
  env: Readonly<Record<string, string | undefined>>,
): Parsed {
  let at = 0;
  while (at < argv.length) {
    const arg = argv[at] ?? "";
    if (arg === "--" || !arg.startsWith("-")) break;
    at += VALUED.some((name) => arg === `--${name}`) ? 2 : 1;
  }
  const [command, ...args] = argv.slice(argv[at] === "--" ? at + 1 : at);
  let o;
  try {
    const text = { type: "string" } as const;
    o = parseArgs({
      args: argv.slice(0, at),
      options: {
        size: text,
        image: text,
        location: text,
        hours: text,
        setup: text,
        "build-image": text,
        script: text,
        list: { type: "boolean" },
        sweep: { type: "boolean" },
        help: { type: "boolean", short: "h" },
      },
    }).values;
  } catch (e) {
    return usage(e instanceof Error ? e.message : String(e));
  }
  if (o.help === true) return { kind: "help" };
  const hours = Number(o.hours ?? DEFAULT_HOURS);
  if (!(hours > 0 && hours <= MAX_HOURS))
    return usage(`--hours takes a number up to ${String(MAX_HOURS)}`);
  const common: Common = {
    size: o.size ?? env["KEEL_BURST_SIZE"] ?? DEFAULT_SIZE,
    image: o.image ?? env["KEEL_BURST_IMAGE"] ?? DEFAULT_IMAGE,
    location: o.location ?? env["KEEL_BURST_LOCATION"],
    lifeMs: hours * 3_600_000,
  };
  const name = o["build-image"];
  const alone = [o.list, o.sweep, name].filter((x) => x !== undefined).length;
  if (alone > 1 || (alone === 1 && command !== undefined))
    return usage("--list, --sweep, --build-image and a command exclude each other");
  if (o.list === true) return { kind: "list", common };
  if (o.sweep === true) return { kind: "sweep", common };
  if (name !== undefined) {
    if (!/^[a-z0-9][a-z0-9-]{0,62}$/.test(name))
      return usage("--build-image takes lower-case letters, digits and -");
    if (o.script === undefined) return usage("--build-image needs --script <file>");
    return {
      kind: "image",
      common: { ...common, image: o.image ?? DEFAULT_IMAGE },
      name,
      script: o.script,
    };
  }
  if (command === undefined || command === "") return usage("no command given");
  // One quoted line would only be looked up as a program's name, on a machine already paid for.
  if (args.length === 0 && /\s/.test(command))
    return usage(`a command line in one word needs a shell: bash -c '${command}'`);
  return { kind: "run", common, command: [command, ...args], setup: o.setup };
}
