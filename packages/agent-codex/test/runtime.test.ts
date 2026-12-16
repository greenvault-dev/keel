import { readFileSync } from "node:fs";
import { checkEventInvariants, checkSnapshot } from "@keel-kit/agent-conformance";
import type { AgentEventBody } from "@keel-kit/agent-contract";
import { readPin, verifyArtifacts } from "@keel-kit/cli-pin";
import { expect, it } from "vitest";
import { fold, offered } from "../src/fold.ts";
import { CODEX_TOOLS, pin } from "../src/index.ts";
import { type Observation, snapshot } from "../src/probe.ts";
import { NotificationSchema, questions, RequestSchema, ResponseSchema } from "../src/protocol.ts";
import { required } from "../src/required.ts";

function read(path: string): string {
  return readFileSync(new URL(path, import.meta.url), "utf8");
}
const { version } = readPin(pin);
const schema: {
  methods: Record<string, { result: { required?: string[] } }>;
  items: { properties: { type: { enum: string[] } } }[];
  notifications: string[];
  requests: string[];
} = JSON.parse(read("../vendor/" + version + "/protocol.schemas.json"));
it("binds RPC and tool catalogs, risk table and observed capabilities to one pin", () => {
  expect(verifyArtifacts(pin, new URL("../", import.meta.url)).ok).toBe(true);
  expect(required).toEqual(
    Object.fromEntries(
      Object.entries(schema.methods).map(([m, s]) => [m, s.result.required ?? []]),
    ),
  );
  const items = schema.items.flatMap((x) => x.properties.type.enum);
  for (const tool of CODEX_TOOLS) expect(items).toContain(tool.name);
  const observation: Observation = JSON.parse(read("observation.json"));
  expect(observation.version).toBe(version);
  expect(
    checkSnapshot({
      file: new URL("../contract.json", import.meta.url),
      live: snapshot(observation),
      env: {},
    }),
  ).toEqual({ ok: true, value: { written: false } });
});
it("replays a projected command approval and a truncated-stream retry from the pin", () => {
  const events: AgentEventBody[] = [{ type: "session_ready", handle: "thread", settings: {} }];
  const f = fold(
    (e) => events.push(e),
    "generation",
    () => true,
  );
  const frames: unknown[] = JSON.parse(read("observed.json"));
  for (const frame of frames) {
    const req = RequestSchema.safeParse(frame).data;
    if (req) {
      expect(schema.requests).toContain(req.method);
      f.request(req);
      for (const [key, slot] of f.requests) {
        expect(slot.request.offered).toEqual(["allow_once", "cancel"]);
        f.respond(key, { kind: "cancel" });
      }
    } else {
      const n = NotificationSchema.parse(frame);
      expect(schema.notifications).toContain(n.method);
      f.notification(n);
    }
  }
  expect(checkEventInvariants(events)).toEqual([]);
  expect(events.at(-1)).toMatchObject({ type: "notice", notice: { kind: "retrying" } });
  expect(offered(["decline"])).toEqual(["deny"]);
  expect(ResponseSchema.safeParse({ id: "bad" }).success).toBe(false);
  expect(questions("i", [{ title: "Same" }, { title: "Same" }]).map((q) => q.id)).toEqual([
    "i:0",
    "i:1",
  ]);
});
