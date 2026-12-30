// runBurst: the caller's files and one command on a machine of their own.
import { err, ok, type Result } from "@keel-kit/result";
import { type BurstFailure, BurstFailures } from "./failures.ts";
import { type BurstDeps, type MachineOptions, seconds, withMachine } from "./machine.ts";
import { commandScript, DEFAULT_SETUP, restoreScript, setupScript } from "./remote.ts";
import { takeSnapshot } from "./snapshot.ts";

export interface BurstOptions extends MachineOptions {
  readonly command: readonly [string, ...string[]];
  readonly cwd: string;
  /** Runs at the top of the checkout before the command. Default DEFAULT_SETUP; "" for none. */
  readonly setup?: string;
}

/** ssh's own exit code when the connection fails or breaks. */
const SSH_FAILED = 255;

/** The value is the command's exit code. */
export async function runBurst(
  o: BurstOptions,
  deps: BurstDeps,
): Promise<Result<number, BurstFailure>> {
  const { clock, say } = deps;
  // First, so a folder that cannot be packed costs nothing.
  const snapshot = await takeSnapshot({ cwd: o.cwd, dir: deps.dir, exec: deps.exec });
  if (!snapshot.ok) return snapshot;
  const s = snapshot.value;
  if (s.withheld.length > 0) say(`left behind, may hold secrets: ${s.withheld.join(", ")}`);
  return withMachine(o, deps, async (_machine, run) => {
    let from = clock.now();
    const lap = (): string => {
      const took = seconds(clock.now() - from);
      from = clock.now();
      return took;
    };
    const copied = await run(restoreScript(s), { input: s.bundle, output: "stderr" });
    if (!copied.ok) return copied;
    if (copied.value !== 0)
      return err(BurstFailures.make("step_failed", "the files did not arrive", { step: "copy" }));
    say(`files copied in ${lap()}`);
    const setup = o.setup ?? DEFAULT_SETUP;
    if (setup !== "") {
      const prepared = await run(setupScript(s, setup), { output: "stderr" });
      if (!prepared.ok) return prepared;
      if (prepared.value !== 0)
        return err(
          BurstFailures.make("step_failed", `setup exited with ${String(prepared.value)}`, {
            step: "setup",
          }),
        );
      say(`setup took ${lap()}`);
    }
    const done = await run(commandScript(s, o.command));
    if (!done.ok) return done;
    if (done.value === SSH_FAILED) say("exit code 255: the connection may have broken");
    say(`command exited with ${String(done.value)} after ${lap()}`);
    return ok(done.value);
  });
}
