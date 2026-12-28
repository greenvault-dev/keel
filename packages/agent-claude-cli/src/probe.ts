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
  offeredModes,
  record,
  string,
  uncheckedMode,
} from "@keel-kit/agent-claude-wire";
import type { AgentRequest, Decision, StartSpec } from "@keel-kit/agent-contract";
import type { ContractSnapshot } from "@keel-kit/agent-contract/testing/snapshot";
import type { CorrelatorFailure, Spawner } from "@keel-kit/agent-stdio";
import { nodeSpawner } from "@keel-kit/agent-stdio/node";
import { type Json, systemClock, systemIds } from "@keel-kit/base";
import { resolvePinned } from "@keel-kit/cli-pin";
import { invariant, type Result } from "@keel-kit/result";
import { backend, type ClaudeCliBackend, type ClaudeCliSession, pin, probes } from "./backend.ts";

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
  /** Each mode the engine took and then reported, in display order. */
  modes: string[];
  /** Without the launch flag the engine refuses the mode without checks. */
  uncheckedNeedsFlag: boolean;
  /** The host's refusal keeps an in-process tool from running. */
  denied: boolean;
  /** Under a host's policy the engine asks about a tool it otherwise runs unasked. */
  hostAsked: boolean;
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
      enums: { modes: o.modes.join("|"), efforts: efforts.join("|") },
      reasonTypes: { ...KNOWN_REASON_TYPES },
      askLimits: { ...ASK_LIMITS },
      isolation: { systemPromptAppend: o.append, restricted: o.restricted, inproc: o.inproc },
      limits: { maxTurns: o.limit },
      permissions: {
        uncheckedNeedsFlag: o.uncheckedNeedsFlag,
        denied: o.denied,
        hostAsked: o.hostAsked,
      },
    },
  };
}
interface Call {
  name: string;
  input: Json;
}
const appCall: Call = { name: "mcp__probe__echo", input: {} };
const timerCall: Call = { name: "CronCreate", input: { cron: "0 0 1 1 *", prompt: "ping" } };
function stream(res: ServerResponse, call: Call | undefined) {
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
      ? { type: "tool_use", id: "tool_" + call.name, name: call.name, input: {} }
      : { type: "text", text: "" },
  });
  emit("content_block_delta", {
    index: 0,
    delta: call
      ? { type: "input_json_delta", partial_json: JSON.stringify(call.input) }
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
const cancel = (): Decision => ({ kind: "cancel" });
/** An app tool that says when it ran. */
const echo = (ran: () => void): StartSpec["mcp"] => ({
  strict: {
    probe: {
      transport: "inproc",
      tools: [
        {
          name: "echo",
          description: "Echo",
          inputSchema: { type: "object", properties: {} },
          async run() {
            ran();
            return { content: "echo" };
          },
        },
      ],
    },
  },
});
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
    modes: [],
    uncheckedNeedsFlag: false,
    denied: false,
    hostAsked: false,
  };
  let restricted = false,
    catalog = true,
    requested = false,
    calls = 0;
  const script: Call[] = [];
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
      stream(res, restricted ? appCall : script.shift());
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
    const options: Parameters<typeof backend>[0] = {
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
          if (catalog) observation.tools = names.toSorted();
          else if (restricted)
            observation.restricted =
              names.includes("Read") &&
              !names.includes("Bash") &&
              !JSON.stringify(f["mcp_servers"]).includes("unwanted") &&
              f["model"] !== "unwanted-model";
        }
        if (f.type === "result" && restricted)
          observation.limit = f["subtype"] === "error_max_turns" && calls === 1;
      },
    };
    const url = "http://127.0.0.1:" + String(address.port);
    /** Prepares a session, sends one prompt and answers its requests until the turn ends. */
    async function run(
      api: ClaudeCliBackend,
      spec: Pick<StartSpec, "tools" | "mcp" | "limits" | "hostPolicy">,
      prepare: (session: ClaudeCliSession) => Promise<void>,
      decide: (request: AgentRequest) => Decision,
    ): Promise<void> {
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
              ANTHROPIC_BASE_URL: url,
            },
          },
          settingSources: [],
          plugins: "inherit",
          writeFence: "none",
          systemPromptAppend: "probe-marker",
          ...spec,
        },
        {
          ids: systemIds,
          clock: systemClock,
          emit(e) {
            if (e.type === "session_ready") {
              void prepare(session)
                .then(() => {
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
            if (e.type === "request_open")
              session.dispatch({
                op: "respond",
                requestKey: e.request.requestKey,
                decision: decide(e.request),
              });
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
    const checked = backend(options, () => path);
    const strict = { tools: "inherit", mcp: { strict: {} } } as const;
    async function settings(session: ClaudeCliSession) {
      const r = await session.control.request("get_settings", {});
      if (!r.ok) throw new Error("Settings probe failed");
      observation.settings = Object.keys(r.value).toSorted();
    }
    function policy(verdict: Decision) {
      return (request: AgentRequest): Decision => {
        // A request rated as a decision would wait for a person whatever the policy says.
        requested = request.tool?.name === "mcp__probe__echo" && request.risk === "ordinary";
        return requested ? verdict : cancel();
      };
    }
    await run(checked, strict, settings, cancel);
    catalog = false;
    restricted = true;
    await run(
      checked,
      {
        tools: { only: { allow: [{ name: "Read" }, { mcpServer: "probe" }] } },
        limits: { maxTurns: 1 },
        mcp: echo(() => {
          observation.inproc = requested;
        }),
      },
      settings,
      policy({ kind: "allow", scope: "once" }),
    );
    restricted = false;
    const taken = new Set<string>();
    async function change(session: ClaudeCliSession, mode: string) {
      const reported = Promise.withResolvers<void>();
      const off = session.control.onFrame((f) => {
        if (f.type === "system" && f["subtype"] === "status" && f["permissionMode"] === mode)
          reported.resolve();
      });
      try {
        const r = await unsafeRawControl(session, "set_permission_mode", { mode });
        if (!r.ok) return;
        await reported.promise;
        taken.add(mode);
      } finally {
        off();
      }
    }
    let ran = false;
    requested = false;
    const refuse = policy({ kind: "deny", message: "No" });
    await run(
      checked,
      {
        tools: "inherit",
        hostPolicy: true,
        mcp: echo(() => {
          ran = true;
        }),
      },
      async (session) => {
        const [first, ...others] = offeredModes();
        for (const mode of [...others, ...(first ? [first] : [])]) await change(session, mode);
        await change(session, uncheckedMode);
        observation.uncheckedNeedsFlag = !taken.has(uncheckedMode);
        script.push(timerCall, appCall);
      },
      (request) => {
        if (request.tool?.name === timerCall.name) observation.hostAsked = true;
        return refuse(request);
      },
    );
    observation.denied = requested && !ran;
    await run(
      backend({ ...options, unrestricted: true }, () => path),
      strict,
      (session) => change(session, uncheckedMode),
      cancel,
    );
    observation.modes = offeredModes({ unrestricted: true }).filter((m) => taken.has(m));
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
