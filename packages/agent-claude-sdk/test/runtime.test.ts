import { readFileSync } from "node:fs";
import { fixtureHandle, fixtureSpec } from "@keel-kit/agent-claude-wire/testing";
import { checkEventInvariants } from "@keel-kit/agent-conformance";
import { systemClock, systemIds } from "@keel-kit/base";
import { expect, it } from "vitest";
import { createClaudeSdkBackend, ENGINE } from "../src/index.ts";
import { createRecordedQuery } from "../src/testing.ts";

it("pins the dependency, native package and bundled CLI together", () => {
  const manifest: unknown = JSON.parse(
    readFileSync(
      new URL("package.json", import.meta.resolve("@anthropic-ai/claude-agent-sdk")),
      "utf8",
    ),
  );
  expect(manifest).toMatchObject({ version: ENGINE.version, claudeCodeVersion: ENGINE.cliVersion });
});
it.each(["sk-ant-oat01-fixture", "Bearer example", "", "oauth-token"])(
  "rejects non-key credentials before creating a query (%s)",
  async (key) => {
    const done = Promise.withResolvers<string>();
    const b = createClaudeSdkBackend({
      credential: { kind: "api_key", read: async () => key },
      query() {
        throw new Error("unexpected query");
      },
    });
    b.start(fixtureSpec("plain_turn"), {
      ids: systemIds,
      clock: systemClock,
      emit(e) {
        if (e.type === "session_exited") done.resolve(e.reason);
        if (e.type === "session_ready") done.resolve("unexpected");
      },
    });
    expect(await done.promise).toBe("auth_required");
  },
);
it("replays a scrubbed SDK query with a pending configuration and no key in options", async () => {
  const replay = createRecordedQuery(new URL("plain.json", import.meta.url));
  const done = Promise.withResolvers<string>();
  const events: unknown[] = [];
  let removed = false,
    options: unknown;
  const b = createClaudeSdkBackend({
    credential: { kind: "api_key", read: async () => "fixture-secret" },
    query(args) {
      options = args.options;
      return replay(args);
    },
    configDirs: {
      sessionsStore: "fixture",
      resolveHome: () => "fixture",
      fresh: async () => ({
        path: "fixture",
        async remove() {
          removed = true;
        },
      }),
    },
  });
  const s = b.start(
    { ...fixtureSpec("plain_turn"), handle: fixtureHandle },
    {
      ids: systemIds,
      clock: systemClock,
      emit(e) {
        events.push(e);
        if (e.type === "session_ready") {
          s.dispatch({ op: "configure", settings: { mode: "plan" } });
          s.dispatch({
            op: "send",
            clientId: "c",
            content: [{ type: "text", text: "ping" }],
            turn: { systemPromptAppend: "extra" },
          });
        }
        if (e.type === "turn_ended") done.resolve(e.outcome);
        if (e.type === "session_exited") done.resolve(e.reason);
      },
    },
  );
  expect(await done.promise).toBe("completed");
  expect(removed).toBe(true);
  expect(JSON.stringify(options)).not.toContain("fixture-secret");
  expect(options).toMatchObject({
    permissionMode: "plan",
    systemPrompt: { append: "extra" },
    strictMcpConfig: true,
    settingSources: [],
  });
  await s.stop();
  expect(checkEventInvariants(events)).toEqual([]);
});
