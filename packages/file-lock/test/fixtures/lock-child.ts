// A child process for the real-process tests, on the system probe and clock. Started with
// --conditions=keel-source. Talks one line at a time on stdout; reads commands from stdin.
//   wrapper <path>  takes the lock, starts a long-lived child, records it, prints {"token","childPid"}
//   race <path>     prints "ready", waits for "go", tries once, prints the outcome, holds until stdin ends
//   beat <path>     takes a progress lock with an auto heartbeat on a referenced clock of its own, prints
//                   "held" and returns: the process must then exit by itself, still holding the lock
import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
import { systemClock } from "@keel-kit/base";
import { tryAcquire } from "../../src/index.ts";

const [mode, path] = process.argv.slice(2);
if (path === undefined) throw new Error("usage: lock-child <wrapper|race|beat> <path>");
// Read stdin only in the modes that take commands: an open stdin keeps the process alive.
const commands = () => createInterface({ input: process.stdin });

if (mode === "wrapper") {
  const lock = tryAcquire({ path, liveness: { mode: "pid" } });
  if (!lock.ok) throw new Error(`wrapper could not lock: ${lock.error.kind}`);
  // Outlives this wrapper; the test kills it by pid. Ignored stdio, so nothing ties it to the wrapper.
  const child = spawn(process.execPath, ["-e", "setInterval(() => {}, 1 << 30)"], {
    stdio: "ignore",
  });
  if (child.pid === undefined) throw new Error("the child did not start");
  lock.value.setChild(child.pid);
  child.unref();
  process.stdout.write(`${JSON.stringify({ token: lock.value.token, childPid: child.pid })}\n`);
  // Stay alive until killed.
  commands().on("close", () => {});
  setInterval(() => {}, 1 << 30);
} else if (mode === "race") {
  process.stdout.write("ready\n");
  let held: { release(): void } | undefined;
  const lines = commands();
  lines.on("line", (line) => {
    if (line !== "go") return;
    const r = tryAcquire({ path, liveness: { mode: "pid" } });
    if (r.ok) held = r.value;
    process.stdout.write(`${r.ok ? "ok" : r.error.kind}\n`);
  });
  lines.on("close", () => {
    held?.release();
    process.exit(0);
  });
} else if (mode === "beat") {
  const lock = tryAcquire({
    path,
    liveness: { mode: "progress", staleAfterMs: 600_000, autoHeartbeatMs: 300_000 },
    clock: systemClock(),
  });
  if (!lock.ok) throw new Error(`beat could not lock: ${lock.error.kind}`);
  process.stdout.write("held\n");
} else {
  throw new Error(`unknown mode ${String(mode)}`);
}
