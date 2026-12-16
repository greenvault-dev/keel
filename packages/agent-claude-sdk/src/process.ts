import { EventEmitter } from "node:events";
import { readFileSync, realpathSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { PassThrough } from "node:stream";
import type { SpawnedProcess, SpawnOptions } from "@anthropic-ai/claude-agent-sdk";
import { type ChildLike, type Spawner, stopChild } from "@keel-kit/agent-stdio";
import type { Clock } from "@keel-kit/base";
import { z } from "zod";

export const ENGINE: {
  readonly name: "claude-agent-sdk";
  readonly version: string;
  readonly cliVersion: string;
} = { name: "claude-agent-sdk", version: "0.3.326", cliVersion: "2.1.326" };
export function bundled(): string {
  const sdk = import.meta.resolve("@anthropic-ai/claude-agent-sdk");
  const req = createRequire(sdk);
  const manifest = z.object({ version: z.literal(ENGINE.version) });
  const meta = manifest.extend({ claudeCodeVersion: z.literal(ENGINE.cliVersion) });
  meta.parse(JSON.parse(readFileSync(new URL("package.json", sdk), "utf8")));
  const musl =
    process.platform === "linux" &&
    !z
      .object({ header: z.object({ glibcVersionRuntime: z.string() }) })
      .safeParse(process.report.getReport()).success;
  const pkg = req.resolve(
    "@anthropic-ai/claude-agent-sdk-" +
      process.platform +
      "-" +
      process.arch +
      (musl ? "-musl" : "") +
      "/package.json",
  );
  manifest.parse(JSON.parse(readFileSync(pkg, "utf8")));
  return realpathSync(join(dirname(pkg), process.platform === "win32" ? "claude.exe" : "claude"));
}

// The SDK needs synchronous Node streams. Buffer writes until the asynchronous
// spawner (possibly changing uid) has installed the pipes.
export function bridge(o: {
  bin: string;
  key: string;
  env: Record<string, string>;
  spawner: Spawner;
  cwd: string;
  clock: Clock;
}): { spawn(this: void, s: SpawnOptions): SpawnedProcess; close(): Promise<void> } {
  let job: Promise<ChildLike> | undefined;
  return {
    spawn(s) {
      if (job || realpathSync(s.command) !== o.bin) throw new Error("Unexpected SDK executable");
      const stdin = new PassThrough(),
        stdout = new PassThrough();
      const events = new EventEmitter();
      events.on("error", () => {});
      const state: { killed: boolean; exitCode: number | null } = { killed: false, exitCode: null };
      job = o.spawner.spawn({
        command: o.bin,
        args: s.args,
        cwd: o.cwd,
        env: { ...o.env, CLAUDE_CODE_API_KEY_FILE_DESCRIPTOR: "3" },
        extraFds: [{ fd: 3, data: o.key }],
      });
      void job.then(
        (child) => {
          child.stdout.onData((chunk) => {
            stdout.write(chunk);
          });
          child.stderr.onData(() => {});
          child.onGone(() => events.emit("error", new Error("Engine pipe closed")));
          child.onExit((code, signal) => {
            proc.exitCode = code;
            stdout.end();
            events.emit("exit", code, signal);
          });
          stdin.setEncoding("utf8");
          stdin.on("data", (chunk: string) => {
            child.stdin.write(chunk);
          });
          stdin.on("end", () => child.stdin.end());
        },
        () => {
          stdout.end();
          events.emit("error", new Error("Engine spawn failed"));
        },
      );
      const proc = Object.assign(events, state, {
        stdin,
        stdout,
        kill(signal: NodeJS.Signals) {
          proc.killed = true;
          void job?.then(
            (c) => c.kill(signal === "SIGKILL" ? "SIGKILL" : "SIGTERM"),
            () => {},
          );
          return true;
        },
      });
      return proc;
    },
    async close() {
      if (job) {
        const child = await job;
        await stopChild(child, { clock: o.clock, graceMs: 500 });
      }
    },
  };
}
