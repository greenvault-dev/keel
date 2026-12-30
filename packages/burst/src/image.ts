// buildImage: runs a script on a fresh machine and saves its disk, so later runs start prepared.
import { err, ok, type Result } from "@keel-kit/result";
import { type BurstFailure, BurstFailures } from "./failures.ts";
import { type BurstDeps, type MachineOptions, until, withMachine } from "./machine.ts";

export interface ImageOptions extends MachineOptions {
  /** The name of the image to save; an existing one gets a new version and loses its older ones. */
  readonly name: string;
  /** A local bash script; it runs as the machine's user, who has sudo. */
  readonly script: string;
}

const CAPTURE_TIMEOUT_MS = 1_800_000;

/** Removes what every machine must have of its own: host keys, the machine id, logs and logins. */
const GENERALIZE = [
  "set -e",
  "sudo cloud-init clean --logs --machine-id",
  "sudo journalctl --rotate -q 2>/dev/null || true",
  "sudo journalctl --vacuum-time=1s -q 2>/dev/null || true",
  "sudo rm -f /etc/ssh/ssh_host_*",
  "sudo apt-get clean",
  "sudo truncate -s 0 /root/.bash_history 2>/dev/null || true",
  'rm -f "$HOME/.bash_history"',
  'truncate -s 0 "$HOME/.ssh/authorized_keys"',
  "sync",
].join("\n");

const failed = (message: string): Result<never, BurstFailure> =>
  err(BurstFailures.make("step_failed", message, { step: "image" }));

export async function buildImage(
  o: ImageOptions,
  deps: BurstDeps,
): Promise<Result<void, BurstFailure>> {
  const { provider, clock } = deps;
  return withMachine(o, deps, async (machine, run, signal) => {
    const built = await run(
      'cat > "$HOME/.build.sh" && bash "$HOME/.build.sh" </dev/null && rm "$HOME/.build.sh"',
      {
        input: o.script,
      },
    );
    if (!built.ok) return built;
    if (built.value !== 0) return failed(`the script exited with ${String(built.value)}`);
    const cleaned = await run(GENERALIZE);
    if (!cleaned.ok) return cleaned;
    if (cleaned.value !== 0) return failed("the machine could not be cleaned for saving");
    const wait = { clock, signal, timeoutMs: CAPTURE_TIMEOUT_MS };
    const stopped = await provider.stop(machine.name);
    if (!stopped.ok) return stopped;
    const still = await until(
      async () => {
        const r = await provider.get(machine.name);
        if (!r.ok) return r;
        return ok(r.value?.state === "stopped" ? true : undefined);
      },
      { ...wait, late: () => failed("the machine did not stop") },
    );
    if (!still.ok) return still;
    deps.say(`saving ${o.name}`);
    const captured = await provider.capture(machine.name, o.name);
    if (!captured.ok) return captured;
    const saved = await until(
      async () => {
        const r = await provider.imageState(o.name);
        if (!r.ok) return r;
        return ok(r.value === "ready" || r.value === "failed" ? r.value : undefined);
      },
      { ...wait, late: () => failed("the image was not ready in time") },
    );
    if (!saved.ok) return saved;
    if (saved.value === "failed") return failed("the provider could not save the image");
    return provider.pruneImage(o.name);
  });
}
