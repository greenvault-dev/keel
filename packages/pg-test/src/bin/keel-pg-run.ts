#!/usr/bin/env node
import { fork } from "node:child_process";
import { homedir } from "node:os";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { randomToken, sleep, systemClock, systemRandom } from "@keel-kit/base";
import { keelPaths } from "@keel-kit/base/paths";
import { type Child, exitCodeOf, type GroupSignal, killGroup, spawnGroup } from "@keel-kit/proc";
import manifest from "../../package.json" with { type: "json" };
import { dockerRunner } from "../docker.ts";
import { localDocker, testPool } from "../pool.ts";

const usage =
  "keel-pg-run --pool NAME --image IMAGE@sha256:DIGEST --database DB --port-env NAME --url-env NAME -- COMMAND [ARG…]";

async function run(args: string[]): Promise<number> {
  const split = args.indexOf("--");
  const options = args.slice(0, split < 0 ? args.length : split);
  const { values } = parseArgs({
    args: options,
    options: {
      pool: { type: "string" },
      image: { type: "string" },
      database: { type: "string" },
      "port-env": { type: "string" },
      "url-env": { type: "string" },
      watch: { type: "string" },
    },
  });
  const { pool, image, database, "port-env": portEnv, "url-env": urlEnv, watch } = values;
  const [command, ...argv] = split < 0 ? [] : args.slice(split + 1);
  if (
    !pool ||
    !image ||
    !database ||
    !portEnv ||
    !urlEnv ||
    portEnv === urlEnv ||
    ![portEnv, urlEnv].every((v) => /^[A-Z][A-Z0-9_]*$/.test(v)) ||
    (watch === undefined ? !command : !process.send || !/^[A-Za-z0-9_-]{24}$/.test(watch))
  )
    throw new Error(usage);

  const clock = systemClock();
  const state = keelPaths(process.env, { home: homedir() }).state;
  const docker = await localDocker(dockerRunner(), process.env);
  const server = testPool(
    { pool, database, image },
    { state, docker, clock, random: systemRandom },
  );
  if (watch !== undefined) {
    // IPC closes even on SIGKILL. A surviving workload still owns its hold until it exits.
    if (process.connected) {
      const disconnected = new Promise<void>((resolve) => {
        process.once("disconnect", resolve);
      });
      process.send?.("ready");
      await disconnected;
    }
    while (await server.held(watch)) await sleep(1000, { clock });
    await server.release(watch);
    return 0;
  }
  if (!command) throw new Error(usage);
  const session = randomToken(systemRandom, 18);
  let child: Child | undefined;
  let received: GroupSignal | undefined;
  for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"] as const) {
    process.on(signal, () => {
      received ??= signal;
      child?.signal(signal);
    });
  }
  const watcher = fork(fileURLToPath(import.meta.url), [...options, "--watch", session], {
    detached: true,
    stdio: "ignore",
    env: { ...process.env, DOCKER_CONTEXT: "", DOCKER_HOST: docker.socket },
  });
  await new Promise<void>((resolve, reject) => {
    watcher.once("error", reject);
    watcher.once("exit", () => reject(new Error("pool monitor failed to start")));
    watcher.once("message", () => resolve());
  });
  watcher.unref();
  watcher.channel?.unref();
  const env = Object.fromEntries(
    Object.entries(process.env).filter((kv): kv is [string, string] => kv[1] !== undefined),
  );
  try {
    const job = await server.reserve(session, process.pid, ({ port, url }) => {
      if (received) throw new Error("interrupted before start");
      const result = spawnGroup(command, argv, {
        stdio: "inherit",
        env: { ...env, [portEnv]: String(port), [urlEnv]: url },
      });
      if (!result.ok) throw new Error(result.error.message);
      child = result.value;
      return child;
    });
    const exit = await job.exited;
    await killGroup(job.pgid, { graceMs: 2000, clock });
    return exitCodeOf(received ? { code: null, signal: received } : exit);
  } catch (e) {
    if (child) await child.exited;
    if (received) return exitCodeOf({ code: null, signal: received });
    throw e;
  }
}

if (process.argv.length === 3 && process.argv[2] === "--version") console.log(manifest.version);
else if (process.argv.length === 3 && process.argv[2] === "--help") console.log(usage);
else
  try {
    process.exitCode = await run(process.argv.slice(2));
  } catch (e) {
    console.error("keel-pg-run:", e instanceof Error ? e.message : "cannot run command");
    process.exitCode = 2;
  }
