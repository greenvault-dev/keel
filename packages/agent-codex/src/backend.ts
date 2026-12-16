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
  type Settled,
  type StartSpec,
} from "@keel-kit/agent-contract";
import { buildChildEnv, type ChildFs, type Spawner, toSettled } from "@keel-kit/agent-stdio";
import { type Json, type JsonObject, systemClock, systemIds } from "@keel-kit/base";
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
import { record, string } from "./protocol.ts";
import { type CodexRpcClient, transport } from "./rpc.ts";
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
    history: true,
    settleBoundMs: timeout * 2,
    isolation: ["mcp", "env"],
    mcpTransports: ["stdio", "http"],
  };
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
        if (!page.ok)
          return page.error.kind === "remote_error" &&
            /not found|unknown|invalid thread|no rollout/i.test(page.error.message)
            ? null
            : undefined;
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
        held = new Set<() => void>();
      let id = "",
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
      function exit(reason: ExitReason, graceMs?: number) {
        if (shutdown) return shutdown;
        closed = true;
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
        if (
          checkSpec(spec, caps).length ||
          spec.settings?.mode ||
          (spec.settings?.model && o.models && !o.models.includes(spec.settings.model))
        )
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
        const params: JsonObject = {
          cwd: spec.cwd,
          approvalPolicy: "on-request",
          sandbox: "read-only",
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
        const model = string(result["model"]) || spec.settings?.model;
        const settings = { ...spec.settings, ...(model ? { model } : {}) };
        f.init(settings);
        ready = true;
        thread.resolve(id);
        d.emit({
          type: "session_ready",
          handle: id,
          settings,
          offers: {
            models: o.models ?? (model ? [model] : []),
            efforts: ["low", "medium", "high"],
          },
        });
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
          ...(turn ? { expectedTurnId: turn } : f.settings),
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
          if (
            s.mode ||
            (s.effort && !["low", "medium", "high"].includes(s.effort)) ||
            (s.model && o.models && !o.models.includes(s.model))
          )
            return { status: "refused", reason: "rejected" };
          f.configure(s);
          return { status: "ok" };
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
