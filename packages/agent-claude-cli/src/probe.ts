import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer, type ServerResponse } from "node:http";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import {
  ASK_LIMITS,
  ClaudeFrameSchema,
  CONTROL_SUBTYPES,
  efforts,
  KNOWN_REASON_TYPES,
  modes,
  record,
  string,
} from "@keel-kit/agent-claude-wire";
import type { ContractSnapshot } from "@keel-kit/agent-contract/testing/snapshot";
import type { CorrelatorFailure, Spawner } from "@keel-kit/agent-stdio";
import { nodeSpawner } from "@keel-kit/agent-stdio/node";
import { type Json, systemClock, systemIds } from "@keel-kit/base";
import { resolvePinned } from "@keel-kit/cli-pin";
import { invariant, type Result } from "@keel-kit/result";
import { backend, type ClaudeCliSession, pin, probes } from "./backend.ts";

export function unsafeRawControl(
  s: ClaudeCliSession,
  subtype: string,
  payload: Json,
): Promise<Result<Json, CorrelatorFailure>> {
  const send = probes.get(s.control);
  invariant(send, "Unknown probe session");
  return send(subtype, payload);
}
export interface Observation {
  version: string;
  tools: string[];
  initialize: string[];
  settings: string[];
  append: boolean;
  restricted: boolean;
  limit: boolean;
  inproc: boolean;
}
export function snapshot(o: Observation): ContractSnapshot {
  return {
    engine: "claude-code",
    version: o.version,
    sections: {
      control: {
        typed: [...CONTROL_SUBTYPES],
        initialize: o.initialize,
        get_settings: Object.fromEntries(o.settings.map((k) => [k, true])),
      },
      catalog: { tools: o.tools },
      enums: { modes: modes.join("|"), efforts: efforts.join("|") },
      reasonTypes: { ...KNOWN_REASON_TYPES },
      askLimits: { ...ASK_LIMITS },
      isolation: { systemPromptAppend: o.append, restricted: o.restricted, inproc: o.inproc },
      limits: { maxTurns: o.limit },
    },
  };
}
function stream(res: ServerResponse, call: boolean) {
  res.writeHead(200, { "content-type": "text/event-stream" });
  function emit(type: string, fields: Json = {}) {
    res.write("event: " + type + "\ndata: " + JSON.stringify({ type, ...record(fields) }) + "\n\n");
  }
  emit("message_start", {
    message: {
      id: "msg_probe",
      type: "message",
      role: "assistant",
      content: [],
      model: "probe",
      stop_reason: null,
      stop_sequence: null,
      usage: { input_tokens: 1, output_tokens: 1 },
    },
  });
  emit("content_block_start", {
    index: 0,
    content_block: call
      ? { type: "tool_use", id: "tool_probe", name: "mcp__probe__echo", input: {} }
      : { type: "text", text: "" },
  });
  emit("content_block_delta", {
    index: 0,
    delta: call
      ? { type: "input_json_delta", partial_json: "{}" }
      : { type: "text_delta", text: "reply" },
  });
  emit("content_block_stop", { index: 0 });
  emit("message_delta", {
    delta: { stop_reason: call ? "tool_use" : "end_turn", stop_sequence: null },
    usage: { output_tokens: 2 },
  });
  emit("message_stop");
  res.end();
}
export interface ProbeOptions {
  candidate?: string;
  cacheRoot?: string;
  root?: string;
}
export async function observe(
  o: ProbeOptions = {},
  spawner: Spawner = nodeSpawner,
): Promise<Observation> {
  const bin = o.candidate
    ? resolve(o.candidate)
    : resolvePinned(pin, o.cacheRoot ? { cacheRoot: o.cacheRoot } : {});
  if (typeof bin !== "string" && !bin.ok)
    throw new Error("Install the pinned engine before probing");
  const path = typeof bin === "string" ? bin : bin.value.bin;
  const home = await mkdtemp(join(o.root ?? tmpdir(), "probe-"));
  const observation: Observation = {
    version: "",
    tools: [],
    initialize: [],
    settings: [],
    append: false,
    restricted: false,
    limit: false,
    inproc: false,
  };
  let restricted = false,
    requested = false,
    calls = 0;
  const server = createServer((req, res) => {
    let body = "";
    req.setEncoding("utf8");
    req.on("data", (chunk: string) => {
      body += chunk;
    });
    req.on("end", () => {
      if (!req.url?.startsWith("/v1/messages") || req.headers["x-api-key"] !== "offline") {
        res.writeHead(404);
        res.end("{}");
        return;
      }
      if (restricted) {
        observation.append = body.includes("probe-marker");
        if (++calls > 1) {
          res.writeHead(400);
          res.end("{}");
          return;
        }
      }
      stream(res, restricted);
    });
  });
  try {
    await new Promise<void>((ready, reject) => {
      server.once("error", reject);
      server.listen(0, "127.0.0.1", ready);
    });
    const address = server.address();
    invariant(address && typeof address !== "string", "Missing loopback listener");
    const config = join(home, ".claude");
    await mkdir(config);
    await writeFile(join(config, "settings.json"), JSON.stringify({ model: "unwanted-model" }));
    await writeFile(
      join(home, ".mcp.json"),
      JSON.stringify({
        mcpServers: {
          unwanted: { type: "http", url: "http://127.0.0.1:" + String(address.port) + "/unwanted" },
        },
      }),
    );
    const api = backend(
      {
        entrypoint: "sdk-ts",
        spawner: { spawn: (r) => spawner.spawn({ ...r, extraFds: [{ fd: 3, data: "offline" }] }) },
        rawTap(value, dir) {
          if (dir !== "in") return;
          const f = ClaudeFrameSchema.parse(value);
          if (f.type === "control_response") {
            const response = record(record(f["response"])["response"]);
            if (response["claude_code_version"]) {
              observation.version = string(response["claude_code_version"]) ?? "";
              observation.initialize = Object.keys(response).toSorted();
            }
          }
          if (f.type === "system" && f["subtype"] === "init") {
            const tools = f["tools"];
            if (!Array.isArray(tools)) return;
            const names = tools.filter((t) => typeof t === "string");
            if (!restricted) observation.tools = names.toSorted();
            else
              observation.restricted =
                names.includes("Read") &&
                !names.includes("Bash") &&
                !JSON.stringify(f["mcp_servers"]).includes("unwanted") &&
                f["model"] !== "unwanted-model";
          }
          if (f.type === "result" && restricted)
            observation.limit = f["subtype"] === "error_max_turns" && calls === 1;
        },
      },
      () => path,
    );
    for (const limited of [false, true]) {
      restricted = limited;
      const done = Promise.withResolvers<void>();
      const timeout = systemClock.setTimeout(() => done.reject(new Error("Probe timeout")), 20000);
      const session = api.start(
        {
          cwd: home,
          env: {
            only: {
              HOME: home,
              PATH: "/usr/bin:/bin",
              CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1",
              CLAUDE_CODE_API_KEY_FILE_DESCRIPTOR: "3",
              ANTHROPIC_BASE_URL: "http://127.0.0.1:" + String(address.port),
            },
          },
          settingSources: [],
          plugins: "inherit",
          writeFence: "none",
          systemPromptAppend: "probe-marker",
          tools: limited
            ? { only: { allow: [{ name: "Read" }, { mcpServer: "probe" }] } }
            : "inherit",
          ...(limited ? { limits: { maxTurns: 1 } } : {}),
          mcp: {
            strict: limited
              ? {
                  probe: {
                    transport: "inproc",
                    tools: [
                      {
                        name: "echo",
                        description: "Echo",
                        inputSchema: { type: "object", properties: {} },
                        async run() {
                          observation.inproc = requested;
                          return { content: "echo" };
                        },
                      },
                    ],
                  },
                }
              : {},
          },
        },
        {
          ids: systemIds,
          clock: systemClock,
          emit(e) {
            if (e.type === "session_ready") {
              void session.control
                .request("get_settings", {})
                .then((r) => {
                  if (!r.ok) throw new Error("Settings probe failed");
                  observation.settings = Object.keys(r.value).toSorted();
                  if (
                    session.dispatch({
                      op: "send",
                      clientId: "probe",
                      content: [{ type: "text", text: "ping" }],
                    }).status !== "ok"
                  )
                    throw new Error("Send failed");
                })
                .catch(done.reject);
            }
            if (e.type === "request_open") {
              requested = e.request.tool?.name === "mcp__probe__echo";
              session.dispatch({
                op: "respond",
                requestKey: e.request.requestKey,
                decision: requested ? { kind: "allow", scope: "once" } : { kind: "cancel" },
              });
            }
            if (e.type === "turn_ended") done.resolve();
            if (e.type === "session_exited") done.reject(new Error(e.reason));
          },
        },
      );
      try {
        await done.promise;
      } finally {
        timeout();
        await session.stop();
      }
    }
    invariant(observation.version && observation.tools.length, "Missing engine metadata");
    return observation;
  } finally {
    server.closeAllConnections();
    server.close();
    await rm(home, { recursive: true, force: true });
  }
}
export async function probeContract(o: ProbeOptions = {}): Promise<ContractSnapshot> {
  return snapshot(await observe(o));
}
