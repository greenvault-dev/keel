import { homedir } from "node:os";
import { resolve as absolute, join } from "node:path";
import {
  type AgentBackend,
  AgentCommandSchema,
  type AgentEventBody,
  type AgentSession,
  type BackendDeps,
  type Capabilities,
  checkDecision,
  checkSpec,
  type ExitReason,
  type HistoryEntry,
  HistoryFailures,
  MINIMAL_CAPABILITIES,
  type Outcome,
  type SendCommand,
  type Settings,
  type Settled,
  type StartSpec,
} from "@keel-kit/agent-contract";
import { buildChildEnv, type ChildFs, type Spawner, toSettled } from "@keel-kit/agent-stdio";
import { type Json, type JsonObject, systemClock, systemIds, withTimeout } from "@keel-kit/base";
import {
  type CacheOptions,
  ensurePinned,
  type Installed,
  type PinFailure,
  type PinRef,
  resolvePinned,
} from "@keel-kit/cli-pin";
import type { Logger } from "@keel-kit/log";
import type { Result } from "@keel-kit/result";
import { err, ok } from "@keel-kit/result";
import { fold } from "./fold.ts";
import {
  CUSTOM,
  difference,
  offeredModes,
  SAFE,
  SAFEST,
  type ThreadState,
  threadState,
  took,
  UNCHECKED,
  updateParams,
} from "./modes.ts";
import { record, string } from "./protocol.ts";
import { type CodexRpcClient, transport } from "./rpc.ts";

const efforts = ["low", "medium", "high"];
const notOffered: AgentEventBody = { type: "notice", notice: { kind: "mode_not_offered" } };
export const pin: PinRef = { pinFile: new URL("../pin.json", import.meta.url) };
export function ensureEngine(o: CacheOptions = {}): Promise<Result<Installed, PinFailure>> {
  return ensurePinned(pin, o);
}
export function resolveHome(env: Readonly<Record<string, string | undefined>>): string {
  return absolute(env["CODEX_HOME"] || join(env["HOME"] || homedir(), ".codex"));
}
export interface CodexOptions {
  cacheRoot?: string;
  spawner: Spawner;
  fs?: ChildFs;
  rpcTimeoutMs?: number;
  maxHeldSends?: number;
  logger?: Logger;
  rawTap?(this: void, msg: Json, dir: "in" | "out"): void;
  env?: Readonly<Record<string, string | undefined>>;
  models?: readonly string[];
  /** Also offer the engine's mode without checks. Off, a session never stays in it. */
  unrestricted?: boolean;
}
export interface CodexSession extends AgentSession {
  readonly rpc: CodexRpcClient;
  readonly threadId: Promise<string | undefined>;
}
export interface CodexBackend extends AgentBackend {
  start(s: StartSpec, d: BackendDeps): CodexSession;
}
export function binary(o: Pick<CodexOptions, "cacheRoot">): string | undefined {
  const r = resolvePinned(pin, o.cacheRoot ? { cacheRoot: o.cacheRoot } : {});
  return r.ok ? r.value.bin : undefined;
}
/**
 * Whether the engine has nothing stored for a thread, which is so until its first turn. Asked after a failed
 * listing, whose own error does not tell.
 */
async function unknown(t: ReturnType<typeof transport>, threadId: string) {
  const r = await t.call("thread/read", { threadId });
  return (
    !r.ok &&
    r.error.kind === "remote_error" &&
    /thread not loaded|invalid thread id/i.test(r.error.message)
  );
}
export function backend(o: CodexOptions, bin: () => string | undefined): CodexBackend {
  const timeout = o.rpcTimeoutMs ?? 15000,
    owners = new Set<string>();
  const caps: Capabilities = {
    ...MINIMAL_CAPABILITIES,
    commands: ["send", "respond", "configure", "interrupt"],
    requestKinds: ["permission", "question"],
    persistentProcess: true,
    fork: true,
    midTurnSend: "steer",
    liveSettings: true,
    history: true,
    settleBoundMs: timeout * 2,
    isolation: ["mcp", "env"],
    mcpTransports: ["stdio", "http"],
  };
  function valid({ model, effort }: Settings): boolean {
    return (
      (!effort || efforts.includes(effort)) && (!model || (o.models ?? [model]).includes(model))
    );
  }
  function spawn(command: string, cwd: string, only?: Readonly<Record<string, string>>) {
    const from = only ?? o.env ?? process.env;
    return o.spawner.spawn({
      command,
      cwd,
      env: buildChildEnv({ from, pass: Object.keys(from) }),
      args: ["app-server"],
    });
  }
  async function pages(cwd: string, threadId?: string) {
    const command = bin();
    if (!command) return undefined;
    const t = transport({ clock: systemClock, ids: systemIds }, timeout, o.rawTap);
    try {
      if (
        !(await t.open(
          await spawn(command, cwd),
          () => {},
          () => {},
        ))
      )
        return undefined;
      let cursor: string | null = null;
      const rows: Json[] = [],
        seen = new Set<string>();
      do {
        const page = await t.call(
          threadId ? "thread/items/list" : "thread/list",
          threadId ? { threadId, cursor, sortDirection: "asc" } : { cwd, cursor },
        );
        if (!page.ok) return threadId && (await unknown(t, threadId)) ? null : undefined;
        const p = record(page.value),
          data = p["data"];
        if (!Array.isArray(data)) return undefined;
        rows.push(...data);
        cursor = string(p["nextCursor"]) || null;
        if (cursor && seen.has(cursor)) return undefined;
        if (cursor) seen.add(cursor);
      } while (cursor);
      return rows;
    } catch {
      return undefined;
    } finally {
      await t.stop();
    }
  }
  return {
    id: "codex",
    capabilities: () => caps,
    async *listHistory(opts) {
      const rows = await pages(opts?.cwd ?? process.cwd());
      for (const row of rows ?? []) {
        const v = record(row),
          handle = string(v["id"]);
        if (handle) yield { handle, summary: string(v["preview"]) } satisfies HistoryEntry;
      }
    },
    async readHistory(handle, opts) {
      const rows = await pages(opts?.cwd ?? process.cwd(), handle);
      if (!rows)
        return err(
          HistoryFailures.make(rows === null ? "not_found" : "unreadable", "Cannot read thread"),
        );
      const events: AgentEventBody[] = [],
        history = fold(
          (b) => events.push(b),
          "history",
          () => false,
        );
      for (const row of rows) history.item(record(row)["item"], true, true);
      return ok(events);
    },
    start(spec, d) {
      const t = transport(d, timeout, o.rawTap),
        thread = Promise.withResolvers<string | undefined>();
      const seen = new Set<string>(),
        held = new Set<() => void>(),
        ended = new AbortController();
      let id = "",
        modes: readonly string[] = [],
        opening: ((state: ThreadState) => void) | undefined,
        /** Where a session that was found without checks is on its way to. */
        leaving: Settings["mode"],
        closed = false,
        ready = false,
        owner = "",
        shutdown: Promise<void> | undefined;
      const f = fold(
        (b) => {
          if (!closed) d.emit(b);
        },
        t.rpc.generation,
        (v) => t.write(v),
      );
      t.rpc.onNotification((n) => {
        if (!ready && !closed && n.method === "thread/tokenUsage/updated" && spec.resume)
          f.notification(n);
        if (n.method === "thread/settings/updated" && !closed && n.params["threadId"] === id) {
          const state = threadState(record(n.params["threadSettings"]));
          if (ready) follow(state);
          else opening?.(state);
          return;
        }
        if (!ready || closed || (n.params["threadId"] && n.params["threadId"] !== id)) return;
        if (
          n.method === "error" &&
          !n.params["willRetry"] &&
          /unauthorized|authentication|401/i.test(JSON.stringify(n.params))
        ) {
          void exit("auth_required");
          return;
        }
        f.notification(n);
      });
      /** The engine applies a change from the next turn and reports the outcome in a notification. */
      async function update(change: Settings, now: Settings): Promise<Settled> {
        return toSettled(
          await t.call("thread/settings/update", { threadId: id, ...updateParams(change, now) }),
        );
      }
      function follow({ settings, unchecked }: ThreadState) {
        const unsafe = unchecked && !o.unrestricted;
        if (unsafe || (leaving && settings.mode === CUSTOM)) {
          if (!unsafe && leaving === SAFEST) {
            void exit("crashed");
            return;
          }
          leaving = unsafe ? SAFE : SAFEST;
          void update({ mode: leaving }, settings).then((r) => {
            if (r.status !== "ok") void exit("crashed");
          });
          return;
        }
        f.confirm(settings);
        if (leaving) d.emit(notOffered);
        leaving = undefined;
      }
      async function configure(change: Settings): Promise<Settled> {
        const now = f.next;
        f.ask(change);
        const r = await update(change, now);
        if (r.status !== "ok") f.refuse();
        return r;
      }
      /** Changes the thread before its first turn. Undefined when the engine does not end up there. */
      async function settle(change: Settings, now: Settings): Promise<Settings | undefined> {
        const reached = new Promise<Settings>((resolve) => {
          opening = (state) => {
            if (took(state, change)) resolve(state.settings);
          };
        });
        const r = await update(change, now);
        if (r.status !== "ok") return undefined;
        const report = await withTimeout(reached, timeout, {
          clock: d.clock,
          signal: ended.signal,
        });
        return report.ok ? report.value : undefined;
      }
      function exit(reason: ExitReason, graceMs?: number) {
        if (shutdown) return shutdown;
        closed = true;
        ended.abort();
        thread.resolve(undefined);
        for (const flush of held) flush();
        shutdown = t
          .stop(graceMs)
          .catch(() => {})
          .then(() => {
            if (owner) owners.delete(owner);
            d.emit({ type: "session_exited", reason, resumable: ready });
          });
        return shutdown;
      }
      async function start() {
        if (checkSpec(spec, caps).length || !valid(spec.settings ?? {}))
          return exit("spec_rejected");
        if (spec.resume && !spec.fork) {
          if (owners.has(spec.resume)) return exit("spec_rejected");
          owners.add(spec.resume);
          owner = spec.resume;
        }
        const command = bin();
        if (!command) return exit("engine_mismatch");
        const child = await spawn(
          command,
          spec.cwd,
          spec.env === "inherit" ? undefined : spec.env.only,
        );
        if (closed) {
          child.stdin.end();
          return;
        }
        const hello = await t.open(
          child,
          (r) => {
            if (ready && !closed && (!r.params["threadId"] || r.params["threadId"] === id))
              f.request(r);
            else t.write({ id: r.id, error: { code: -32601, message: "Inactive thread" } });
          },
          () => {
            if (!closed) void exit("crashed");
          },
        );
        if (!hello) return exit("handshake_failed");
        const presets = await t.call("collaborationMode/list", {});
        if (closed) return;
        modes = offeredModes(presets.ok ? presets.value : undefined, o.unrestricted);
        // A thread that was in a combination without a token resumes in it, so there is nothing to set.
        const asked = spec.settings?.mode === CUSTOM ? undefined : spec.settings?.mode;
        const refused = asked === UNCHECKED && !o.unrestricted;
        const wanted = refused ? SAFE : asked;
        if (wanted && !modes.includes(wanted)) return exit("spec_rejected");
        const params: JsonObject = {
          cwd: spec.cwd,
          ...(spec.settings?.model ? { model: spec.settings.model } : {}),
        };
        if (spec.mcp !== "inherit") {
          const config = await t.call("config/read", { cwd: spec.cwd });
          if (!config.ok) return exit("spec_rejected");
          const current = record(config.value)["config"];
          if (!current || Object.keys(record(record(current)["mcp_servers"])).length)
            return exit("spec_rejected");
          const servers: JsonObject = {};
          for (const [name, s] of Object.entries(spec.mcp.strict)) {
            if (!/^[a-zA-Z0-9_-]+$/.test(name) || name === "__proto__" || s.transport === "inproc")
              return exit("spec_rejected");
            servers[name] =
              s.transport === "stdio"
                ? { command: s.command, args: [...s.args], env: { ...s.env } }
                : { url: s.url, http_headers: { ...s.headers } };
          }
          params["config"] = { mcp_servers: servers };
        }
        if (spec.resume) {
          params["threadId"] = spec.resume;
          params["excludeTurns"] = true;
        }
        const opened = await t.call(
          spec.resume ? (spec.fork ? "thread/fork" : "thread/resume") : "thread/start",
          params,
        );
        if (closed) return;
        if (!opened.ok)
          return exit(
            /authentication|401|unauthorized/i.test(opened.error.message)
              ? "auth_required"
              : opened.error.kind === "remote_error" && params["model"]
                ? "spec_rejected"
                : "handshake_failed",
          );
        const result = record(opened.value);
        id = string(record(result["thread"])["id"]);
        if (
          !id ||
          (owner && owner !== id) ||
          (!owner && owners.has(id)) ||
          (spec.fork && id === spec.resume)
        )
          return exit("handshake_failed");
        if (spec.mcp !== "inherit") {
          const list = await t.rpc.call("mcpServerStatus/list", { threadId: id });
          if (closed) return;
          if (!list.ok || list.value.nextCursor || !Array.isArray(list.value.data))
            return exit("spec_rejected");
          const names = new Set(list.value.data.map((row) => string(record(row)["name"])));
          if (
            names.size !== Object.keys(spec.mcp.strict).length ||
            Object.keys(spec.mcp.strict).some((name) => !names.has(name))
          )
            return exit("spec_rejected");
        }
        owners.add(id);
        owner = id;
        const state = threadState(result);
        const unsafe = refused || (!wanted && state.unchecked && !o.unrestricted);
        const mode = unsafe ? SAFE : wanted,
          effort = spec.settings?.effort,
          { model: current } = state.settings;
        // A thread, or the person's own settings, can name a model the app does not list.
        const listed = current && o.models?.includes(current) === false ? o.models[0] : undefined;
        const change = difference(state.settings, {
          ...(listed ? { model: listed } : {}),
          ...(effort ? { effort } : {}),
          ...(mode ? { mode } : {}),
        });
        let settings = change ? await settle(change, state.settings) : state.settings;
        if (settings && unsafe && settings.mode !== SAFE)
          settings = await settle({ mode: SAFEST }, settings);
        if (closed) return;
        // The caller can start again without the settings it named, but not without the way out of an unsafe mode.
        if (!settings) return exit(wanted || effort ? "spec_rejected" : "handshake_failed");
        const { model } = settings;
        f.init(settings);
        ready = true;
        thread.resolve(id);
        d.emit({
          type: "session_ready",
          handle: id,
          settings,
          offers: {
            models: o.models ?? (model ? [model] : []),
            efforts,
            modes,
          },
        });
        if (unsafe) d.emit(notOffered);
        for (const flush of held) flush();
      }
      const starting = start().catch(() => exit("spawn_failed"));
      async function send(c: SendCommand): Promise<Settled> {
        if (closed) return { status: "refused", reason: "not_running" };
        if (f.busy) {
          seen.delete(c.clientId);
          return { status: "refused", reason: "busy" };
        }
        const turn = f.turn;
        if (!turn) f.send = c;
        const input = c.content.map((p) =>
          p.type === "text"
            ? { type: "text", text: p.text }
            : { type: "image", url: "data:" + p.mediaType + ";base64," + p.data },
        );
        const r = await t.call(turn ? "turn/steer" : "turn/start", {
          threadId: id,
          input,
          clientUserMessageId: c.clientId,
          ...(turn ? { expectedTurnId: turn } : {}),
        });
        if (!r.ok) {
          if (!turn) f.send = undefined;
          return toSettled(r);
        }
        if (turn) f.prompt(c, true);
        return { status: "ok", delivery: turn ? "steered" : "started" };
      }
      function dispatch(raw: Parameters<AgentSession["dispatch"]>[0]): Outcome {
        if (closed) return { status: "refused", reason: "not_running" };
        const c = AgentCommandSchema.safeParse(raw).data;
        if (!c) return { status: "refused", reason: "rejected" };
        if (!caps.commands.includes(c.op)) return { status: "refused", reason: "unsupported" };
        if (c.op === "send") {
          if (c.turn && Object.keys(c.turn).length)
            return { status: "refused", reason: "unsupported" };
          if (seen.has(c.clientId)) return { status: "refused", reason: "rejected" };
          if (!ready && held.size >= (o.maxHeldSends ?? 8))
            return { status: "refused", reason: "busy" };
          seen.add(c.clientId);
          if (ready) return { status: "pending", settled: send(c) };
          return {
            status: "pending",
            settled: new Promise<Settled>((resolve) => {
              const flush = () => {
                held.delete(flush);
                cancel();
                resolve(send(c));
              };
              const cancel = d.clock.setTimeout(() => {
                held.delete(flush);
                resolve({ status: "refused", reason: "timeout" });
              }, timeout);
              held.add(flush);
            }),
          };
        }
        if (!ready) return { status: "refused", reason: "not_ready" };
        if (c.op === "configure") {
          const s = c.settings;
          if ((s.mode && !modes.includes(s.mode)) || !valid(s))
            return { status: "refused", reason: "rejected" };
          const change = difference(f.next, s);
          return change ? { status: "pending", settled: configure(change) } : { status: "ok" };
        }
        if (c.op === "respond") {
          const slot = f.requests.get(c.requestKey);
          if (!slot) return { status: "refused", reason: "unknown_request" };
          if (
            !checkDecision(slot.request, c.decision).ok ||
            (c.decision.kind === "allow" && c.decision.updatedInput !== undefined)
          )
            return { status: "refused", reason: "rejected" };
          return f.respond(c.requestKey, c.decision)
            ? { status: "ok" }
            : { status: "error", message: "Cannot reply" };
        }
        if (!f.turn) return { status: "refused", reason: "not_ready" };
        f.close();
        return {
          status: "pending",
          settled: t.call("turn/interrupt", { threadId: id, turnId: f.turn }).then(toSettled),
        };
      }
      return {
        rpc: t.rpc,
        threadId: thread.promise,
        dispatch,
        async stop(graceMs) {
          await exit("stopped", graceMs);
          await starting;
        },
      };
    },
  };
}
