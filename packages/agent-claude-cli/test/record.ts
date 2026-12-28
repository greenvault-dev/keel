// Unpublished. Only the probe's closed, offline scenarios can reach this recorder.
import { parseArgs } from "node:util";
import { record, string } from "@keel-kit/agent-claude-wire";
import { fixtureHandle } from "@keel-kit/agent-claude-wire/testing";
import { type RecordedLine, recordSession, scrub } from "@keel-kit/agent-conformance";
import { nodeSpawner } from "@keel-kit/agent-stdio/node";
import { type Json, systemClock } from "@keel-kit/base";
import { observe } from "../src/probe.ts";

function project(lines: RecordedLine[]): RecordedLine[] {
  const ids = new Map<string, string>();
  function id(raw: Json | undefined) {
    const key = string(raw) ?? "";
    if (!ids.has(key)) ids.set(key, "control-" + String(ids.size));
    return ids.get(key) ?? "unknown";
  }
  const output: RecordedLine[] = [];
  for (const line of lines) {
    if (!("value" in line)) continue;
    const frame = record(line.value);
    const value = Object.fromEntries(
      Object.entries(frame).filter(([k]) =>
        [
          "type",
          "subtype",
          "state",
          "status",
          "session_id",
          "event",
          "message",
          "result",
          "total_cost_usd",
          "usage",
          "request",
          "response",
          "parent_tool_use_id",
        ].includes(k),
      ),
    );
    if (value["session_id"]) value["session_id"] = fixtureHandle;
    if (frame["request_id"]) value["request_id"] = id(frame["request_id"]);
    if (value["response"]) {
      const r = record(value["response"]),
        body = record(r["response"]);
      value["response"] = {
        subtype: r["subtype"] ?? null,
        request_id: id(r["request_id"]),
        response: body["claude_code_version"]
          ? { claude_code_version: body["claude_code_version"] }
          : body["effective"]
            ? {}
            : body,
      };
    }
    output.push({ dir: line.dir, value });
  }
  return output;
}
const { values, positionals } = parseArgs({
  options: { candidate: { type: "string" } },
  allowPositionals: true,
});
const [role, cacheRoot] = positionals;
if (role !== "plain_turn" && role !== "inproc_tool" && role !== "observation")
  throw new Error("Choose plain_turn, inproc_tool or observation");
const captures: ReturnType<typeof recordSession>[] = [];
const observation = await observe(
  { ...values, ...(cacheRoot ? { cacheRoot } : {}) },
  {
    async spawn(r) {
      const child = await nodeSpawner.spawn(r);
      captures.push(
        recordSession({
          child,
          clock: systemClock,
          scrubbers: [scrub.homeDir(r.cwd), scrub.secrets(["offline"])],
        }),
      );
      return child;
    },
  },
);
if (role === "observation") console.log(JSON.stringify(observation, null, 2));
else {
  const capture = captures[role === "plain_turn" ? 0 : 1];
  if (!capture || capture.truncated()) throw new Error("Incomplete recording");
  console.log(
    JSON.stringify(
      { version: observation.version, role, lines: project(capture.lines()) },
      null,
      2,
    ),
  );
}
