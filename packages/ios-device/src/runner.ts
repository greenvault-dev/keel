import { setTimeout as delay } from "node:timers/promises";
import { type Json, systemClock } from "@keel-kit/base";
import {
  type A11yNode,
  DEFAULT_TIMEOUT_MS,
  type DriveFailure,
  type Point,
  type ResourceType,
} from "@keel-kit/drive";
import type { Logger } from "@keel-kit/log";
import { type Exec, runBounded, type Stopper } from "@keel-kit/proc";
import type { Supervisor } from "@keel-kit/proc/supervisor";
import { err, ok } from "@keel-kit/result";
import { allowances, type BuildRunnerConfig, projectArgs, scheme } from "./build.ts";
import {
  type Access,
  type Answer,
  authorize,
  classifyRunnerLine,
  fail,
  obj,
  ownerFailure,
  str,
  tunnelAddress,
} from "./core.ts";

export interface DragOptions {
  pressMs?: number;
  ms?: number;
  holdMs?: number;
}
export interface StartRunner extends Access {
  udid: string;
  timeoutMs: number;
  owner: Supervisor<ResourceType> | "detached";
}
export interface Runner {
  status(addr: string): Promise<"ready" | "down">;
  start(o: StartRunner): Promise<Answer<{ adopted: boolean }>>;
  stop(o: { udid: string }): Promise<Answer<void>>;
  tap(p: Point, holdMs?: number): Promise<Answer<void>>;
  drag(a: Point, b: Point, o?: DragOptions): Promise<Answer<void>>;
  pinch(c: Point, scale: number, ms?: number): Promise<Answer<void>>;
  typeText(t: string, replace?: boolean): Promise<Answer<string>>;
  tree(): Promise<Answer<A11yNode>>;
  activate(bundle: string): Promise<Answer<void>>;
  home(): Promise<Answer<void>>;
  frontmost(): Promise<Answer<string>>;
}
const portDefault = 8100;
function url(addr: string, port: number) {
  return "http://" + (addr.includes(":") ? "[" + addr + "]" : addr) + ":" + String(port);
}
export function appiumCaps(
  base: Record<string, Json>,
  addr: string,
  port: number = portDefault,
): Record<string, Json> {
  return { ...base, "appium:webDriverAgentUrl": url(addr, port) };
}

function node(v: unknown): A11yNode {
  const raw = obj(v),
    r = obj(raw["rect"]),
    x = r["x"],
    y = r["y"],
    width = r["width"],
    height = r["height"],
    children: unknown = raw["children"];
  const name = str(raw["label"]) || str(raw["name"]),
    id = str(raw["rawIdentifier"]) || str(raw["identifier"]),
    value = raw["value"];
  return {
    role: str(raw["type"]).replace(/^XCUIElementType/, ""),
    ...(id ? { id } : {}),
    ...(name ? { name } : {}),
    ...(typeof value === "string" ? { value } : {}),
    ...(typeof x === "number" &&
    typeof y === "number" &&
    typeof width === "number" &&
    typeof height === "number"
      ? { frame: { unit: "pt", x, y, width, height } }
      : {}),
    states: [
      ...(String(raw["isVisible"]) === "0" || raw["isVisible"] === false ? ["hidden"] : []),
      ...(String(raw["isFocused"]) === "1" ? ["focused"] : []),
    ],
    ...(Array.isArray(children) ? { children: children.map(node) } : {}),
  };
}
const move = (p: Point, duration: number) => ({
  type: "pointerMove",
  duration,
  x: Math.round(p.x),
  y: Math.round(p.y),
  origin: "viewport",
});
function finger(id: string, a: Point, b: Point, o: DragOptions) {
  return {
    type: "pointer",
    id,
    parameters: { pointerType: "touch" },
    actions: [
      move(a, 0),
      { type: "pointerDown", button: 0 },
      { type: "pause", duration: o.pressMs ?? 0 },
      ...(a === b ? [] : [move(b, o.ms ?? 350)]),
      { type: "pause", duration: o.holdMs ?? 0 },
      { type: "pointerUp", button: 0 },
    ],
  };
}
const owned = new Map<string, Runner>();
export const runnerStopper: Stopper = {
  async stop(id) {
    const runner = owned.get(id);
    if (runner && !(await runner.stop({ udid: id })).ok)
      throw new Error("Cannot verify runner shutdown");
  },
  async isGone(id) {
    return !owned.has(id);
  },
};
export interface WdaConfig extends BuildRunnerConfig {
  port?: number;
  logger?: Logger;
  exec: Exec;
  env: Record<string, string>;
}
export function wdaRunner(cfg: WdaConfig): Runner {
  const port = cfg.port ?? portDefault;
  let access: StartRunner | undefined,
    session = "",
    adopted = false,
    exited = false,
    ready = false,
    problem: DriveFailure | undefined;
  const cancel = new AbortController();
  let processDone: Promise<void> | undefined;
  async function request(
    addr: string,
    path: string,
    body?: unknown,
    timeout = DEFAULT_TIMEOUT_MS["ios-device"],
  ) {
    try {
      const r = await fetch(url(addr, port) + path, {
        redirect: "error",
        signal: AbortSignal.timeout(timeout),
        ...(body === undefined
          ? {}
          : {
              method: "POST",
              headers: { "content-type": "application/json" },
              body: JSON.stringify(body),
            }),
      });
      if (!r.ok) return undefined;
      const data = obj(await r.json());
      return "value" in data && !obj(data["value"])["error"] ? data : undefined;
    } catch (error) {
      // Only a refused connection proves that the port has closed.
      return obj(error instanceof Error ? error.cause : undefined)["code"] === "ECONNREFUSED"
        ? null
        : undefined;
    }
  }
  async function endpoint() {
    if (!access) return fail("RUNNER_NOT_READY", "Runner not started");
    const permit = await authorize(access);
    if (!permit.ok) return permit;
    const addr = await tunnelAddress(cfg.exec, access.udid);
    const current = await authorize(access);
    return current.ok ? addr : current;
  }
  async function call(path: string, body?: unknown, global = false): Promise<Answer<unknown>> {
    if (!session || exited) return fail("RUNNER_NOT_READY", "Runner unavailable");
    const a = await endpoint();
    if (!a.ok) return a;
    const r = await request(
      a.value,
      (global ? "" : "/session/" + encodeURIComponent(session)) + path,
      body,
    );
    return r ? ok(r["value"]) : fail("RUNNER_NOT_READY", "WebDriverAgent command failed");
  }
  async function post(path: string, body: unknown, global = false) {
    const r = await call(path, body, global);
    return r.ok ? ok() : r;
  }
  const actions = (...items: ReturnType<typeof finger>[]) => post("/actions", { actions: items });
  const runner: Runner = {
    async status(addr) {
      return obj((await request(addr, "/status", undefined, 1500))?.["value"])["ready"] === true
        ? "ready"
        : "down";
    },
    async start(o) {
      if (access || o.lease?.device !== o.udid || owned.has(o.udid))
        return fail("RUNNER_SHARED", "Runner already in use or lease mismatch");
      access = o;
      const first = await endpoint();
      if (!first.ok) return first;
      let status = await request(first.value, "/status", undefined, 1500);
      adopted = obj(status?.["value"])["ready"] === true;
      if (!adopted) {
        if (status !== null)
          return fail("RUNNER_NOT_READY", "Cannot establish that the runner port is free");
        const remaining = o.lease.until - Date.now();
        if (remaining <= 0) return err(ownerFailure("consent-required"));
        const ttl = Math.min(remaining, 86400000);
        const deadline = Date.now() + Math.min(o.timeoutMs, ttl);
        const watch = setInterval(() => {
          void authorize(o).then((permit) => {
            if (!permit.ok) {
              problem = permit.error;
              cancel.abort();
            }
          });
        }, 1000);
        processDone = runBounded(
          "xcodebuild",
          [
            "test-without-building",
            ...projectArgs({ ...cfg, scheme }),
            "-destination",
            "id=" + o.udid,
            ...allowances(Math.ceil(ttl / 1000)),
          ],
          {
            clock: systemClock(),
            env: { ...cfg.env, TEST_RUNNER_USE_PORT: String(port) },
            timeoutMs: ttl,
            signal: cancel.signal,
            streamOnly: true,
            guardOwner: true,
            onLine(line) {
              const state = classifyRunnerLine(line);
              if (state && "needsOwner" in state) {
                problem = ownerFailure(state.needsOwner);
                return "abort";
              }
              if (state) ready = true;
              return "continue";
            },
          },
        ).then(() => {
          clearInterval(watch);
          exited = true;
        });
        while (Date.now() < deadline) {
          if (exited) break;
          await delay(200);
          if (!ready) continue;
          const address = await endpoint();
          if (!address.ok) {
            problem = address.error;
            break;
          }
          status = await request(address.value, "/status", undefined, 1500);
          if (obj(status?.["value"])["ready"] === true) break;
        }
        if (exited || !ready || !status || obj(status["value"])["ready"] !== true || problem) {
          cancel.abort();
          await processDone;
          if (problem) return err(problem);
          return Date.now() >= deadline
            ? err(ownerFailure("unknown-device-prompt"))
            : fail(
                "RUNNER_NOT_READY",
                "Runner exited before ready",
                "Build the signed runner first.",
              );
        }
      }
      session = str(status?.["sessionId"]);
      if (!session) {
        const a = await endpoint();
        const created = a.ok
          ? await request(a.value, "/session", {
              capabilities: { alwaysMatch: { shouldTerminateApp: false }, firstMatch: [{}] },
            })
          : undefined;
        session = str(created?.["sessionId"]) || str(obj(created?.["value"])["sessionId"]);
        if (!session) {
          cancel.abort();
          await processDone;
          return fail("RUNNER_NOT_READY", "Unable to open WDA session");
        }
      }
      if (!adopted) owned.set(o.udid, runner);
      if (o.owner !== "detached")
        try {
          await o.owner.claim({
            kind: "resource",
            type: "runner",
            id: o.udid,
            startedByUs: !adopted,
          });
        } catch {
          await runner.stop(o);
          return fail("LAUNCH_FAILED", "Supervisor rejected the runner claim");
        }
      cfg.logger?.info("drive.runner.ready", { adopted });
      return ok({ adopted });
    },
    async stop({ udid }) {
      if (!access || access.udid !== udid) return fail("RUNNER_SHARED", "Different runner owner");
      if (adopted || !processDone) return ok();
      const a = await endpoint();
      if (!exited && a.ok) {
        const status = await request(a.value, "/status", undefined, 1500);
        if (!exited && status?.["sessionId"] === session && (await authorize(access)).ok) {
          await request(a.value, "/wda/shutdown", undefined, 2000);
          await Promise.race([processDone, delay(500)]);
        }
      }
      cancel.abort();
      await processDone;
      const after = await endpoint();
      if (!after.ok || !exited || (await request(after.value, "/status", undefined, 1500)) !== null)
        return fail("TEARDOWN_INCOMPLETE", "Could not verify runner stopped");
      cfg.logger?.info("drive.runner.stopped");
      owned.delete(udid);
      return ok();
    },
    tap(p, holdMs = 0) {
      return actions(finger("touch", p, p, { holdMs: holdMs || 60 }));
    },
    drag(a, b, o = {}) {
      return actions(finger("touch", a, b, o));
    },
    pinch(c, scale, ms = 350) {
      const side = (sign: number) => {
        const span = sign * Math.min(40, c.x / Math.max(1, scale));
        return finger(
          String(sign),
          { ...c, x: c.x + span },
          { ...c, x: c.x + span * scale },
          { ms },
        );
      };
      return actions(side(-1), side(1));
    },
    async tree() {
      const r = await call("/source?format=json");
      if (!r.ok) return r;
      const root = node(r.value);
      return root.role ? ok(root) : fail("RUNNER_NOT_READY", "Missing accessibility tree");
    },
    activate(bundleId) {
      return post("/wda/apps/activate", { bundleId });
    },
    home() {
      return post("/wda/homescreen", {}, true);
    },
    async frontmost() {
      const r = await call("/wda/activeAppInfo");
      return r.ok ? ok(str(obj(r.value)["bundleId"])) : r;
    },
    async typeText(t, replace = false) {
      const active = await call("/element/active");
      if (!active.ok) return active;
      const element = obj(active.value),
        id = str(element["element-6066-11e4-a52e-4f735466cecf"]) || str(element["ELEMENT"]);
      if (!id) return fail("TARGET_NOT_FOUND", "Focus an editable field first");
      const path = "/element/" + encodeURIComponent(id);
      if (replace) {
        const cleared = await post(path + "/clear", {});
        if (!cleared.ok) return cleared;
      }
      const before = await call(path + "/attribute/value");
      if (!before.ok) return before;
      const typed = await post("/wda/keys", { value: [t] });
      if (!typed.ok) return typed;
      const after = await call(path + "/attribute/value");
      if (!after.ok) return after;
      const value = str(after.value);
      if (typeof after.value !== "string" || value !== (replace ? "" : str(before.value)) + t)
        return fail(
          "TYPE_MISMATCH",
          "Field value did not match",
          "Check the field before typing again.",
        );
      return ok(value);
    },
  };
  return runner;
}
