import { once } from "node:events";
import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { json } from "node:stream/consumers";
import type { AgentEventBody, Settings, StartSpec } from "@keel-kit/agent-contract";
import type { ContractSnapshot } from "@keel-kit/agent-contract/testing/snapshot";
import type { CorrelatorFailure, Spawner } from "@keel-kit/agent-stdio";
import { nodeSpawner } from "@keel-kit/agent-stdio/node";
import { type Json, systemClock, systemIds, withTimeout } from "@keel-kit/base";
import { invariant, type Result } from "@keel-kit/result";
import {
  backend,
  binary,
  type CodexBackend,
  type CodexOptions,
  type CodexSession,
} from "./backend.ts";
import { approvalRisk } from "./fold.ts";
import { difference, offeredModes } from "./modes.ts";
import { CODEX_TOOLS, record, string } from "./protocol.ts";
import { rawCalls } from "./rpc.ts";
export function unsafeRawCall(
  session: CodexSession,
  method: string,
  params: Json,
): Promise<Result<Json, CorrelatorFailure>> {
  const call = rawCalls.get(session.rpc);
  invariant(call, "Unknown session");
  return call(method, params);
}
const turnEnded = (e: AgentEventBody): boolean => e.type === "turn_ended";
export interface Observation {
  version: string;
  steer: boolean;
  fork: boolean;
  resume: boolean;
  history: boolean;
  usage: boolean;
  rateLimits: boolean;
  isolated: boolean;
  /** What reading a thread without a turn answers. */
  unstarted: string;
  /** Tools of a connected server, in every mode. */
  connected: {
    /** Where the engine asks before a tool, and before one that is marked as only reading. */
    asked: string[];
    askedToRead: string[];
    /** Where the tool ran although each question was declined. */
    ran: string[];
  };
  modes: {
    /** Each token the engine took and then reported, in display order. */
    taken: string[];
    /** Where a thread starts when the person's settings name nothing. */
    start: string;
    /** Where it starts when they name the mode without checks, with and without the option. */
    unchecked: string;
    safe: string;
    /** The safe start is announced once and still holds when the thread is resumed. */
    announced: boolean;
    kept: boolean;
    /** A change during a turn stays pending until the turn ends. */
    pending: boolean;
    /** Plan is still on when the thread is resumed. */
    planKept: boolean;
    /** A change of model and effort leaves the person's own writable roots and network access alone. */
    rootsKept: boolean;
  };
}
export function snapshot({
  version,
  modes,
  connected,
  ...measurements
}: Observation): ContractSnapshot {
  return {
    engine: "codex",
    version,
    sections: {
      risk: { ...approvalRisk },
      tools: Object.fromEntries(CODEX_TOOLS.map((t) => [t.name, t.family])),
      measurements,
      connected: Object.fromEntries(Object.entries(connected).map(([k, v]) => [k, v.join("|")])),
      modes: { ...modes, taken: modes.taken.join("|") },
    },
  };
}
export async function probeContract(
  o: {
    candidate?: string;
    cacheRoot?: string;
    spawner?: Spawner;
    root?: string;
    observe?(value: Observation): void;
  } = {},
): Promise<ContractSnapshot> {
  const command = o.candidate ?? binary(o);
  invariant(command, "Missing verified Codex pin");
  const home = await mkdtemp(join(o.root ?? tmpdir(), "keel-probe-"));
  let count = 0;
  const calls: Json[] = [],
    ran: string[] = [];
  /** A connected server with a tool that sends and one that is marked as only reading. */
  async function connectedServer(req: IncomingMessage, res: ServerResponse) {
    const { id, method, params } = record(req.method === "POST" ? await json(req) : undefined);
    if (id === undefined) {
      res.writeHead(req.method === "POST" ? 202 : 405).end();
      return;
    }
    if (method === "tools/call") ran.push(string(record(params)["name"]));
    const inputSchema = { type: "object" };
    const result: Json =
      method === "initialize"
        ? {
            protocolVersion: record(params)["protocolVersion"] ?? null,
            capabilities: { tools: {} },
            serverInfo: { name: "app", version: "1" },
          }
        : method === "tools/list"
          ? {
              tools: [
                { name: "send", inputSchema },
                { name: "look", inputSchema, annotations: { readOnlyHint: true } },
              ],
            }
          : { content: [{ type: "text", text: "done" }] };
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ jsonrpc: "2.0", id, result }));
  }
  const server = createServer((req, res) => {
    if (req.url === "/mcp") {
      void connectedServer(req, res);
      return;
    }
    req.resume();
    if (req.url !== "/v1/responses") {
      res.writeHead(404);
      res.end();
      return;
    }
    const n = ++count,
      id = "resp_" + n;
    res.writeHead(200, { "content-type": "text/event-stream" });
    function send(type: string, extra: Json) {
      res.write(
        "event: " + type + "\ndata: " + JSON.stringify({ type, ...record(extra) }) + "\n\n",
      );
    }
    send("response.created", { response: { id } });
    systemClock.setTimeout(() => {
      const call = calls.shift();
      const item = {
        type: "message",
        role: "assistant",
        id: "msg_" + n,
        content: [{ type: "output_text", text: "Local reply" }],
      };
      if (!call) {
        send("response.output_item.added", { item: { ...item, content: [] } });
        send("response.output_text.delta", { item_id: item.id, delta: "Local reply" });
      }
      send("response.output_item.done", { item: call ?? item });
      send("response.completed", {
        response: {
          id,
          usage: {
            input_tokens: 10,
            output_tokens: 4,
            total_tokens: 14,
            input_tokens_details: { cached_tokens: 2 },
          },
        },
      });
      res.end();
    }, 350);
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const active = new Set<CodexSession>();
  try {
    const address = server.address();
    invariant(address && typeof address !== "string", "Missing local port");
    const base = `http://127.0.0.1:${address.port}/v1`;
    async function configured(name: string, own = "") {
      const dir = join(home, name);
      await mkdir(dir, { recursive: true });
      await writeFile(
        join(dir, "config.toml"),
        `model_provider="fixture"
model="gpt-5.4-mini"
check_for_update_on_startup=false
${own}
[analytics]
enabled=false
[feedback]
enabled=false
[model_providers.fixture]
name="fixture"
base_url="${base}"
wire_api="responses"
requires_openai_auth=false
`,
      );
      return {
        HOME: dir,
        CODEX_HOME: dir,
        PATH: "/usr/bin:/bin",
        NO_PROXY: "127.0.0.1,localhost",
        HTTP_PROXY: "http://127.0.0.1:1",
        HTTPS_PROXY: "http://127.0.0.1:1",
      };
    }
    const env = await configured("");
    const specIn = (only: Readonly<Record<string, string>>): StartSpec => ({
      cwd: home,
      tools: "inherit",
      plugins: "inherit",
      settingSources: "inherit",
      writeFence: "none",
      mcp: { strict: {} },
      env: { only },
    });
    const spec = specIn(env);
    let version = "",
      isolated = true;
    const clients = new Set<string>();
    let sandbox: Json = null;
    const common: CodexOptions = {
      spawner: o.spawner ?? nodeSpawner,
      env,
      rawTap(v, dir) {
        if (dir !== "in") return;
        const msg = record(v),
          result = record(msg["result"]);
        if (result["userAgent"]) {
          version = string(result["userAgent"]).split(" ")[0]?.split("/")[1] ?? "";
          isolated &&= string(result["codexHome"]).startsWith(home);
        }
        const state = record(record(msg["params"])["threadSettings"]);
        sandbox = result["sandbox"] ?? state["sandboxPolicy"] ?? sandbox;
        const item = record(record(msg["params"])["item"]);
        if (item["type"] === "userMessage") clients.add(string(item["clientId"]));
      },
    };
    const engine = backend(common, () => command);
    const open = backend({ ...common, unrestricted: true }, () => command);
    const events: AgentEventBody[] = [],
      started = Promise.withResolvers<void>(),
      ended = Promise.withResolvers<void>();
    function start(s: StartSpec) {
      const session = engine.start(s, {
        clock: systemClock,
        ids: systemIds,
        emit(e) {
          events.push(e);
          if (e.type === "turn_started") started.resolve();
          if (e.type === "turn_ended") ended.resolve();
        },
      });
      active.add(session);
      return session;
    }
    /** Starts a session whose events are waited for in order. */
    async function visit(from: CodexBackend, s: StartSpec) {
      const seen: AgentEventBody[] = [];
      let at = 0,
        settings: Settings = {},
        wake: (() => void) | undefined;
      const session = from.start(s, {
        clock: systemClock,
        ids: systemIds,
        emit(e) {
          seen.push(e);
          wake?.();
        },
      });
      active.add(session);
      async function until(match: (e: AgentEventBody) => boolean): Promise<void> {
        for (;;) {
          while (at < seen.length) {
            const e = seen[at++];
            if (e?.type === "session_ready" || e?.type === "settings") settings = e.settings;
            if (e && match(e)) return;
          }
          const more = Promise.withResolvers<void>();
          wake = more.resolve;
          const r = await withTimeout(more.promise, 10000, { clock: systemClock });
          invariant(r.ok, "Mode probe stalled: " + JSON.stringify(seen));
        }
      }
      const inForce = (change: Settings) =>
        until((e) => e.type === "settings" && !e.pending && !difference(e.settings, change));
      await until((e) => e.type === "session_ready");
      return {
        session,
        until,
        inForce,
        mode: () => settings.mode ?? "",
        notices: () =>
          seen.filter((e) => e.type === "notice" && e.notice.kind === "mode_not_offered").length,
        async begin() {
          session.dispatch({
            op: "send",
            clientId: systemIds.next(),
            content: [{ type: "text", text: "Go" }],
          });
          await until((e) => e.type === "turn_started");
        },
        async change(change: Settings) {
          session.dispatch({ op: "configure", settings: change });
          await inForce(change);
        },
        async stop() {
          await session.stop();
          active.delete(session);
          return (await session.threadId) ?? "";
        },
      };
    }
    const every = offeredModes({ data: [{ mode: "plan" }] }, true);
    async function probeConnected(): Promise<Observation["connected"]> {
      const url = new URL("/mcp", base).href;
      const a = await visit(open, {
        ...spec,
        mcp: { strict: { app: { transport: "http", url, headers: {} } } },
      });
      const seen: Observation["connected"] = { asked: [], askedToRead: [], ran: [] };
      for (const mode of every.toReversed()) {
        await a.change({ mode });
        for (const name of ["send", "look"]) {
          const id = systemIds.next();
          calls.push({
            type: "function_call",
            id,
            call_id: id,
            namespace: "mcp__app",
            name,
            arguments: "{}",
          });
          let requestKey = "";
          await a.begin();
          await a.until((e) => {
            if (e.type === "request_open") ({ requestKey } = e.request);
            return !!requestKey || turnEnded(e);
          });
          if (requestKey) {
            (name === "send" ? seen.asked : seen.askedToRead).unshift(mode);
            a.session.dispatch({
              op: "respond",
              requestKey,
              decision: { kind: "deny", message: "No" },
            });
            await a.until(turnEnded);
          }
        }
        if (ran.splice(0).includes("send")) seen.ran.unshift(mode);
      }
      await a.stop();
      return seen;
    }
    async function probeUnstarted(): Promise<string> {
      const a = await visit(engine, spec);
      const r = await engine.readHistory?.(await a.stop(), { cwd: home });
      return r?.ok === false ? r.error.kind : "found";
    }
    async function probeModes(): Promise<Observation["modes"]> {
      const taken = new Set<string>();
      const a = await visit(open, spec);
      const inherited = a.mode();
      await a.begin();
      await a.until(turnEnded);
      for (const mode of every.toReversed()) {
        await a.change({ mode });
        taken.add(mode);
      }
      await a.change({ mode: inherited });
      await a.begin();
      a.session.dispatch({ op: "configure", settings: { mode: "plan" } });
      await a.until((e) => e.type === "settings" && e.pending?.mode === "plan");
      const pending = a.mode() === inherited;
      await a.until(turnEnded);
      await a.inForce({ mode: "plan" });
      const planned = await visit(open, { ...spec, resume: await a.stop() });
      await planned.stop();

      const never = specIn(
        await configured("never", 'approval_policy="never"\nsandbox_mode="danger-full-access"'),
      );
      const full = await visit(open, never);
      await full.stop();
      const safe = await visit(engine, never);
      await safe.begin();
      await safe.until(turnEnded);
      const again = await visit(engine, { ...never, resume: await safe.stop() });
      await again.stop();

      const extra = join(home, "extra");
      const roots = await visit(
        engine,
        specIn(
          await configured(
            "roots",
            `sandbox_mode="workspace-write"
[sandbox_workspace_write]
network_access=true
writable_roots=[${JSON.stringify(extra)}]`,
          ),
        ),
      );
      await roots.change({ model: "other", effort: "high" });
      const policy = record(sandbox);
      await roots.stop();
      return {
        taken: every.filter((m) => taken.has(m)),
        start: inherited,
        unchecked: full.mode(),
        safe: safe.mode(),
        announced: safe.notices() === 1,
        kept: again.mode() === safe.mode() && again.notices() === 0,
        pending,
        planKept: planned.mode() === "plan",
        rootsKept:
          roots.mode() === "auto" &&
          policy["networkAccess"] === true &&
          JSON.stringify(policy["writableRoots"]) === JSON.stringify([extra]),
      };
    }
    const first = start(spec);
    async function send(clientId: string) {
      const r = first.dispatch({
        op: "send",
        clientId,
        content: [{ type: "text", text: clientId }],
      });
      return r.status === "pending" ? await r.settled : r;
    }
    const sent = await send("first");
    const handle = await first.threadId;
    invariant(
      handle && sent.status === "ok",
      "Pinned handshake or held send failed: " + JSON.stringify(events),
    );
    invariant(
      (await withTimeout(started.promise, 10000, { clock: systemClock })).ok,
      "No turn started",
    );
    const steer = await send("second");
    invariant(
      (await withTimeout(ended.promise, 20000, { clock: systemClock })).ok,
      "No turn ended",
    );
    const end = events.find((e) => e.type === "turn_ended");
    invariant(end?.outcome === "completed" && count > 0, "Local turn failed");
    await first.stop();
    active.delete(first);
    const resumed = start({ ...spec, resume: handle });
    const same = await resumed.threadId;
    await resumed.stop();
    active.delete(resumed);
    const fork = start({ ...spec, resume: handle, fork: true });
    const other = await fork.threadId;
    await fork.stop();
    active.delete(fork);
    const modes = await probeModes();
    const connected = await probeConnected();
    const unstarted = await probeUnstarted();
    const past = await engine.readHistory?.(handle, { cwd: home });
    const observation = {
      version,
      isolated,
      unstarted,
      connected,
      modes,
      steer:
        steer.status === "ok" &&
        steer.delivery === "steered" &&
        clients.has("first") &&
        clients.has("second"),
      resume: same === handle,
      fork: !!other && other !== handle,
      history: !!past?.ok && past.value.some((e) => e.type === "item_open" && e.kind === "text"),
      usage:
        end.usage?.inputTokens === 8 &&
        end.usage.cacheReadTokens === 2 &&
        end.usage.outputTokens === 4,
      rateLimits: events.some((e) => e.type === "notice" && e.notice.kind === "rate_limited"),
    };
    o.observe?.(observation);
    return snapshot(observation);
  } finally {
    await Promise.all([...active].map((s) => s.stop()));
    server.closeAllConnections();
    server.close();
  }
}
