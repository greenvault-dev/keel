import { once } from "node:events";
import { mkdtemp, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AgentEventBody, StartSpec } from "@keel-kit/agent-contract";
import type { ContractSnapshot } from "@keel-kit/agent-contract/testing/snapshot";
import type { CorrelatorFailure, Spawner } from "@keel-kit/agent-stdio";
import { nodeSpawner } from "@keel-kit/agent-stdio/node";
import { type Json, systemClock, systemIds, withTimeout } from "@keel-kit/base";
import { invariant, type Result } from "@keel-kit/result";
import { backend, binary, type CodexSession } from "./backend.ts";
import { approvalRisk } from "./fold.ts";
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
export interface Observation {
  version: string;
  steer: boolean;
  fork: boolean;
  resume: boolean;
  history: boolean;
  usage: boolean;
  rateLimits: boolean;
  isolated: boolean;
}
export function snapshot({ version, ...measurements }: Observation): ContractSnapshot {
  return {
    engine: "codex",
    version,
    sections: {
      risk: { ...approvalRisk },
      tools: Object.fromEntries(CODEX_TOOLS.map((t) => [t.name, t.family])),
      measurements,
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
  const server = createServer((req, res) => {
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
      const item = {
        type: "message",
        role: "assistant",
        id: "msg_" + n,
        content: [{ type: "output_text", text: "Local reply" }],
      };
      send("response.output_item.added", { item: { ...item, content: [] } });
      send("response.output_text.delta", { item_id: item.id, delta: "Local reply" });
      send("response.output_item.done", { item });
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
    await writeFile(
      join(home, "config.toml"),
      `model_provider="fixture"
model="gpt-5.4-mini"
check_for_update_on_startup=false
[analytics]
enabled=false
[feedback]
enabled=false
[model_providers.fixture]
name="fixture"
base_url="http://127.0.0.1:${address.port}/v1"
wire_api="responses"
requires_openai_auth=false
`,
    );
    const env = {
      HOME: home,
      CODEX_HOME: home,
      PATH: "/usr/bin:/bin",
      NO_PROXY: "127.0.0.1,localhost",
      HTTP_PROXY: "http://127.0.0.1:1",
      HTTPS_PROXY: "http://127.0.0.1:1",
    };
    const spec: StartSpec = {
      cwd: home,
      tools: "inherit",
      plugins: "inherit",
      settingSources: "inherit",
      writeFence: "none",
      mcp: { strict: {} },
      env: { only: env },
    };
    let version = "",
      isolated = false;
    const clients = new Set<string>();
    const engine = backend(
      {
        spawner: o.spawner ?? nodeSpawner,
        env,
        rawTap(v, dir) {
          if (dir !== "in") return;
          const msg = record(v),
            result = record(msg["result"]);
          if (result["userAgent"]) {
            version = string(result["userAgent"]).split(" ")[0]?.split("/")[1] ?? "";
            isolated = result["codexHome"] === home;
          }
          const item = record(record(msg["params"])["item"]);
          if (item["type"] === "userMessage") clients.add(string(item["clientId"]));
        },
      },
      () => command,
    );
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
    const past = await engine.readHistory?.(handle, { cwd: home });
    const observation = {
      version,
      isolated,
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
