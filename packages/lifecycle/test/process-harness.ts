// The process contract's harness over a real Node process: the scenario runs in a child, which the test
// signals with kill and ends through stdin.
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { SHUTDOWN_SIGNALS, type ShutdownSignal } from "../src/index.ts";
import type { ProcessHarness, ProcessOutcome } from "../src/testing.ts";

const child = fileURLToPath(new URL("./fixtures/process-child.ts", import.meta.url));

const isSignal = (s: string): s is ShutdownSignal => SHUTDOWN_SIGNALS.some((x) => x === s);

/** The longest wait for one line from the child or for its exit; past it the child is killed. */
const STEP_MS = 5_000;

/** p, or a rejection after STEP_MS; the caller's catch then kills the child. */
const bounded = <T>(p: Promise<T>, what: string): Promise<T> => {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const stall = new Promise<never>((_, stalled) => {
    timer = setTimeout(() => stalled(new Error(`the child stalled: ${what}`)), STEP_MS);
  });
  return Promise.race([p, stall]).finally(() => clearTimeout(timer));
};

export const childProcessHarness: ProcessHarness = (scenario) =>
  new Promise<ProcessOutcome>((resolve, reject) => {
    const proc = spawn(
      process.execPath,
      ["--conditions=keel-source", child, JSON.stringify(scenario)],
      {
        stdio: ["pipe", "pipe", "inherit"],
      },
    );
    const handled: ShutdownSignal[] = [];
    let buffer = "";
    const state = { exited: false };
    let waiting: (() => void) | undefined;
    const wake = (): void => {
      const w = waiting;
      waiting = undefined;
      w?.();
    };
    const fail = (e: unknown): void => {
      if (!state.exited) proc.kill("SIGKILL");
      reject(e);
    };
    /** Resolves on the next line from the child, or when it exits. */
    const next = (what: string): Promise<void> =>
      bounded(
        new Promise((r) => {
          waiting = r;
        }),
        what,
      );
    proc.stdout.setEncoding("utf8");
    proc.stdout.on("data", (chunk: string) => {
      buffer += chunk;
      let nl = buffer.indexOf("\n");
      while (nl >= 0) {
        const line = buffer.slice(0, nl);
        buffer = buffer.slice(nl + 1);
        if (isSignal(line)) handled.push(line);
        wake();
        nl = buffer.indexOf("\n");
      }
    });
    const done = new Promise<ProcessOutcome["ended"]>((res) => {
      proc.on("exit", (code, signal) => {
        state.exited = true;
        wake();
        if (signal !== null && isSignal(signal)) res({ kind: "signal", signal });
        else res({ kind: "exit", code: code ?? -1 });
      });
    });
    proc.on("error", fail);
    void (async () => {
      await next("ready");
      for (const sig of scenario.deliver) {
        if (state.exited) break;
        const seen = handled.length;
        proc.kill(sig);
        while (!state.exited && handled.length === seen) await next(sig);
        // The handler reports before it exits; wait for the exit rather than signal a dying process.
        if (scenario.exitOn?.signal === sig) await bounded(done, "exit");
      }
      if (!state.exited) proc.stdin.end("end\n");
      resolve({ handled, ended: await bounded(done, "exit") });
    })().catch(fail);
  });
