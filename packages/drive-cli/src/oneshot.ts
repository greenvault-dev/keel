import { delimiter, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { randomToken, systemRandom } from "@keel-kit/base";
import { type Artifact, DEFAULT_TIMEOUT_MS, type DriveFailure, type Driver } from "@keel-kit/drive";
import { scratchDir } from "@keel-kit/drive/node";
import {
  createStopperRegistry,
  type InProcessOwner,
  inProcessOwner,
  nodeTeardownDeps,
  runBounded,
} from "@keel-kit/proc";
import { type RunningService, readLaunchConfig, startService } from "@keel-kit/proc/service";
import type { Supervisor } from "@keel-kit/proc/supervisor";
import { ok, type Result } from "@keel-kit/result";
import {
  type Answer,
  type Command,
  clock,
  type Env,
  failure,
  many,
  opt,
  roots,
  usage,
} from "./common.ts";
import { execute } from "./verbs.ts";
import type { Opened } from "./web.ts";
export async function serve(
  c: Command,
  owner: Supervisor<string> | InProcessOwner<string>,
  logFile?: string,
): Promise<Result<RunningService | undefined, DriveFailure>> {
  const cfg = opt(c, "serve");
  if (!cfg) return ok(undefined);
  const config = readLaunchConfig(process.cwd(), cfg);
  if (!config.ok) return usage("Invalid launch configuration");
  const r = await startService(config.value, owner, {
    timeoutMs: DEFAULT_TIMEOUT_MS.server,
    ...(logFile ? { logFile } : {}),
  });
  if (r.ok) return r;
  const e = r.error;
  return failure(
    e.kind === "server_exited" ? "SERVER_EXITED" : "SERVER_NOT_UP",
    "Development server failed",
    "Check launch configuration.",
    "tail" in e ? e.tail : [],
  );
}
export function local(url: string): boolean {
  try {
    const u = new URL(url);
    return (
      ["http:", "https:"].includes(u.protocol) &&
      !u.username &&
      !u.password &&
      ["127.0.0.1", "localhost", "[::1]"].includes(u.hostname)
    );
  } catch {
    return false;
  }
}
export async function script(
  c: Command,
  env: Env,
  scratch: string,
  cdp: string,
  signal: AbortSignal,
): Promise<Answer> {
  const file = c.args[0];
  if (c.args.length !== 1 || !file || !/\.(mjs|ts|py)$/.test(file))
    return usage("run SCRIPT.mjs|ts|py -- ARGS");
  const python = file.endsWith(".py");
  const dir = fileURLToPath(new URL("../", import.meta.url));
  const ms = Number(opt(c, "timeout") ?? DEFAULT_TIMEOUT_MS.runner);
  if (!Number.isSafeInteger(ms) || ms < 1) return usage("Invalid timeout");
  const result = await runBounded(
    python ? "python3" : process.execPath,
    [resolve(file), ...c.extra],
    {
      clock,
      signal,
      timeoutMs: ms,
      env: {
        ...env,
        KEEL_DRIVE_CDP: cdp,
        KEEL_DRIVE_SCRATCH: scratch,
        PYTHONPATH: [dir, env["PYTHONPATH"]].filter(Boolean).join(delimiter),
      },
    },
  );
  if (!result.ok) return failure("TOOL_MISSING", "Script runtime unavailable");
  const { code, stdout, stderr, timedOut } = result.value;
  return code === 0
    ? ok({ code, stdout, stderr, scratch, recording: "CLI page only" })
    : failure(
        timedOut ? "WAIT_TIMEOUT" : "LAUNCH_FAILED",
        "Script failed with exit " + String(code),
        "Inspect the script output.",
        stderr.split("\n").slice(-10),
      );
}
export async function interrupted<T>(fn: (signal: AbortSignal) => Promise<T>): Promise<T> {
  const controller = new AbortController(),
    abort = () => controller.abort();
  const signals = ["SIGINT", "SIGTERM", "SIGHUP"] as const;
  for (const name of signals) process.on(name, abort);
  try {
    return await fn(controller.signal);
  } finally {
    for (const name of signals) process.off(name, abort);
  }
}
async function check(
  d: Driver,
  c: Command,
  name: string,
): Promise<Result<{ shot: Artifact; state: unknown; errors: unknown[] }, DriveFailure>> {
  const wait = opt(c, "wait");
  if (wait) {
    const r = await execute({ ...c, verb: "wait", args: [wait] }, d);
    if (!r.ok) return r;
  }
  const shot = await d.shot(name);
  if (!shot.ok) return shot;
  const logs = await d.logs(),
    requests = await d.requests();
  if (!logs.ok) return logs;
  if (!requests.ok) return requests;
  const errors = [
    ...logs.value.filter((x) => x.level === "error"),
    ...requests.value.filter((x) => x.status !== undefined && x.status >= 400),
  ];
  if (errors.length && !c.flags["no-fail"])
    return failure(
      "TARGET_NOT_FOUND",
      "Page reported errors",
      "Review logs or use --no-fail for diagnostics.",
    );
  return ok({ shot: shot.value, state: await d.state(), errors });
}
export async function oneShot(
  c: Command,
  env: Env,
  signal: AbortSignal,
  factory?: () => Driver,
): Promise<Answer> {
  const owner = inProcessOwner(
    nodeTeardownDeps({ stoppers: createStopperRegistry<string>([]), saveRecord: async () => {} }),
  );
  const runId = "once-" + randomToken(systemRandom, 9);
  const dir = scratchDir({
    session: runId,
    paths: roots(env).paths,
    env,
  });
  if (!dir.ok) return dir;
  const scratch = dir.value;
  async function run(): Promise<Answer> {
    const server = await serve(c, owner);
    if (!server.ok) return server;
    const service = server.value;
    const url = (c.verb === "check" ? c.args[0] : opt(c, "url")) ?? service?.url;
    if (
      c.verb === "check" &&
      (!url || c.args.length > 1 || (!local(url) && !c.flags["allow-remote"]))
    )
      return usage("check requires a loopback URL or --allow-remote");
    const presets = many(c, "preset");
    const results: unknown[] = [];
    for (const [i, preset] of (presets.length ? presets : [undefined]).entries()) {
      const opened: Result<Opened, DriveFailure> = factory
        ? ok({ driver: factory() })
        : await (await import("./web.ts")).web(c, env, scratch, url, preset);
      if (!opened.ok) return opened;
      const { driver, cdpEndpoint } = opened.value;
      let answer: Answer;
      let complete = false;
      try {
        if (signal.aborted) return failure("LAUNCH_FAILED", "Interrupted");
        if (factory && url) {
          const r = await driver.open({ url });
          if (!r.ok) return r;
        }
        answer =
          c.verb === "run"
            ? cdpEndpoint
              ? await script(c, env, scratch, cdpEndpoint, signal)
              : usage("No debugging endpoint")
            : c.verb === "check"
              ? await check(driver, c, runId + "-" + (preset ?? "desktop") + "-" + String(i))
              : await execute(c, driver);
      } finally {
        complete = (await driver.close()).complete;
      }
      if (!complete) return failure("TEARDOWN_INCOMPLETE", "Could not close the browser");
      if (service?.exited())
        return failure(
          "SERVER_EXITED",
          "Development server exited",
          "Check the server log.",
          service.tail(),
        );
      if (!answer.ok || c.verb !== "check") return answer;
      results.push(answer.value);
    }
    return ok(results);
  }
  let answer: Answer,
    complete = false;
  try {
    answer = await run();
  } finally {
    complete = (await owner.cleanup()).complete;
  }
  return complete ? answer : failure("TEARDOWN_INCOMPLETE", "Service teardown failed");
}
