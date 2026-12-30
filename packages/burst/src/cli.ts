// The bin's body: reads the command line, runs it and turns every outcome into an exit code.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { systemClock, systemRandom } from "@keel-kit/base";
import { boundedExec, exitCodeOf } from "@keel-kit/proc";
import type { Result } from "@keel-kit/result";
import { type Common, parseBurstArgs, USAGE } from "./args.ts";
import type { BurstFailure } from "./failures.ts";
import { buildImage } from "./image.ts";
import { type BurstDeps, seconds, sweep } from "./machine.ts";
import { machineExpiry } from "./names.ts";
import type { MachineProvider } from "./provider.ts";
import { runBurst } from "./run.ts";
import { ubicloud } from "./ubicloud.ts";

/** Exit codes of burst itself; any other is the command's own. */
export const BURST_EXIT = { usage: 2, expired: 124, failed: 125 } as const;

const SIGNALS = ["SIGINT", "SIGTERM", "SIGHUP"] as const;
/** What a local ssh and git may see: never the provider's token. */
const PASSED_ENV = ["PATH", "HOME", "LANG", "LC_ALL", "TMPDIR"];

/** An image is saved from a small disk; Ubicloud takes at most 40 GiB. */
const IMAGE_MACHINE = { size: "standard-2", diskGib: 40 };

export interface CliDeps {
  readonly env: Readonly<Record<string, string | undefined>>;
  readonly cwd: string;
  readonly stdout: (line: string) => void;
  readonly stderr: (line: string) => void;
}

export async function burstCli(argv: readonly string[], deps: CliDeps): Promise<number> {
  const { env } = deps;
  const say = (line: string): void => deps.stderr(`burst: ${line}`);
  const p = parseBurstArgs(argv, env);
  if (p.kind === "help") {
    deps.stdout(USAGE);
    return 0;
  }
  if (p.kind === "usage") {
    say(p.message);
    deps.stderr(USAGE);
    return BURST_EXIT.usage;
  }
  const token = env["UBI_TOKEN"] ?? "";
  const project = env["UBI_PROJECT"] ?? "";
  if (token === "" || project === "") {
    say(`${token === "" ? "UBI_TOKEN" : "UBI_PROJECT"} is not set`);
    return BURST_EXIT.usage;
  }
  const provider = providerFor(token, project, p.common);
  const clock = systemClock;
  const report = (r: Result<unknown, BurstFailure>): number => {
    if (r.ok) return 0;
    say(r.error.message);
    return r.error.kind === "expired" ? BURST_EXIT.expired : BURST_EXIT.failed;
  };
  if (p.kind === "list") return report(await list(provider, clock.now(), deps.stdout));
  if (p.kind === "sweep") {
    const r = await sweep(provider, clock);
    if (r.ok) for (const name of r.value) say(`deleted ${name}`);
    return report(r);
  }

  const abort = new AbortController();
  let received: (typeof SIGNALS)[number] | undefined;
  const handlers = SIGNALS.map((sig) => {
    const on = (): void => {
      if (received !== undefined) return;
      received = sig;
      say(`${sig}: stopping and deleting the machine`);
      abort.abort();
    };
    process.on(sig, on);
    return [sig, on] as const;
  });
  const local: Record<string, string> = {};
  for (const name of PASSED_ENV) {
    const value = env[name];
    if (value !== undefined) local[name] = value;
  }
  const dir = mkdtempSync(join(tmpdir(), "keel-burst-"));
  try {
    const run: BurstDeps = {
      provider,
      clock,
      dir,
      say,
      env: local,
      random: systemRandom,
      exec: boundedExec({ clock, env: local }),
      signal: abort.signal,
    };
    const { size, image, lifeMs } = p.common;
    const r =
      p.kind === "image"
        ? await buildImage({ ...IMAGE_MACHINE, image, lifeMs, name: p.name, script: p.script }, run)
        : await runBurst(
            {
              size,
              image,
              lifeMs,
              cwd: deps.cwd,
              command: p.command,
              ...(p.setup === undefined ? {} : { setup: p.setup }),
            },
            run,
          );
    if (received !== undefined) return exitCodeOf({ code: null, signal: received });
    return r.ok && typeof r.value === "number" ? r.value : report(r);
  } finally {
    for (const [sig, on] of handlers) process.off(sig, on);
    rmSync(dir, { recursive: true, force: true });
  }
}

function providerFor(token: string, project: string, common: Common): MachineProvider {
  return ubicloud({
    token,
    project,
    ...(common.location === undefined ? {} : { location: common.location }),
  });
}

/** One line per burst machine: name, size, state and time left. */
async function list(
  provider: MachineProvider,
  now: number,
  print: (line: string) => void,
): Promise<Result<void, BurstFailure>> {
  const all = await provider.list();
  if (!all.ok) return all;
  for (const m of all.value) {
    const expiry = machineExpiry(m.name);
    if (expiry === undefined) continue;
    const left = expiry <= now ? "expired" : `expires in ${seconds(expiry - now)}`;
    print([m.name, m.size, m.detail, left].join("\t"));
  }
  return { ok: true, value: undefined };
}
