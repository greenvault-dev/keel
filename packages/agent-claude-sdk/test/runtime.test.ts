import { readFileSync } from "node:fs";
import { offeredModes } from "@keel-kit/agent-claude-wire";
import { fixtureHandle, fixtureSpec } from "@keel-kit/agent-claude-wire/testing";
import { checkEventInvariants } from "@keel-kit/agent-conformance";
import type { AgentEventBody, StartSpec } from "@keel-kit/agent-contract";
import { systemClock, systemIds } from "@keel-kit/base";
import { expect, it } from "vitest";
import { createClaudeSdkBackend, ENGINE } from "../src/index.ts";
import { createRecordedQuery } from "../src/testing.ts";

const configDirs = {
  sessionsStore: "fixture",
  resolveHome: () => "fixture",
  fresh: async () => ({ path: "fixture", async remove() {} }),
};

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
it.each<[string, Partial<StartSpec>, string]>([
  ["a mode that does not exist", { settings: { mode: "nope" } }, "settings.mode: nope"],
  ["a handle of another backend", { resume: "thread-1" }, "another backend"],
  ["personal settings", { settingSources: ["user"] }, "Pass []"],
  [
    "the engine's own variable",
    { env: { only: { ANTHROPIC_BASE_URL: "x" } } },
    "ANTHROPIC_BASE_URL",
  ],
])("says why it does not start with %s", async (_, spec, message) => {
  const done = Promise.withResolvers<AgentEventBody>();
  createClaudeSdkBackend({
    credential: { kind: "api_key", read: async () => "fixture" },
    configDirs,
  }).start(
    { ...fixtureSpec("plain_turn"), ...spec },
    { ids: systemIds, clock: systemClock, emit: done.resolve },
  );
  expect(await done.promise).toMatchObject({
    reason: "spec_rejected",
    message: expect.stringContaining(message),
  });
});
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
it("starts the next turn in the mode the engine changed to and passes on why it asks", async () => {
  const used: unknown[] = [];
  const events: AgentEventBody[] = [];
  let step = Promise.withResolvers<void>();
  const b = createClaudeSdkBackend({
    credential: { kind: "api_key", read: async () => "fixture" },
    configDirs,
    query: ({ options }) => ({
      async interrupt() {},
      close() {},
      async *[Symbol.asyncIterator]() {
        used.push(options?.permissionMode);
        expect(options?.allowDangerouslySkipPermissions).toBeUndefined();
        const signal = new AbortController().signal;
        const base = { signal, toolUseID: "t" };
        await options?.canUseTool?.(
          "Bash",
          {},
          { ...base, requestId: "a" + used.length, decisionReason: "x" },
        );
        // The SDK passes the type on, although its own types leave it out.
        const typed = { decisionReason: "x", decisionReasonType: "safetyCheck" };
        await options?.canUseTool?.(
          "Bash",
          {},
          { ...base, ...typed, requestId: "b" + used.length },
        );
        await options?.canUseTool?.(
          "Bash",
          {},
          { ...base, ...typed, requestId: "c" + used.length, suppressAlwaysAllowRule: true },
        );
        yield { type: "system", subtype: "status", status: null, permissionMode: "default" };
        yield { type: "result", subtype: "success" };
        yield { type: "system", subtype: "session_state_changed", state: "idle" };
      },
    }),
  });
  const s = b.start(
    { ...fixtureSpec("plain_turn"), settings: { mode: "bypassPermissions" } },
    {
      ids: systemIds,
      clock: systemClock,
      emit(e) {
        events.push(e);
        if (e.type === "request_open")
          s.dispatch({
            op: "respond",
            requestKey: e.request.requestKey,
            decision: { kind: "deny", message: "No" },
          });
        if (e.type === "notice" || e.type === "turn_ended") step.resolve();
        if (e.type === "session_exited") step.reject(new Error(e.reason));
      },
    },
  );
  await step.promise;
  expect(events).toMatchObject([
    { settings: { mode: "default" }, offers: { modes: offeredModes() } },
    { notice: { kind: "mode_not_offered" } },
  ]);
  s.dispatch({ op: "configure", settings: { mode: "plan" } });
  for (const clientId of ["1", "2"]) {
    step = Promise.withResolvers<void>();
    s.dispatch({ op: "send", clientId, content: [{ type: "text", text: "go" }] });
    await step.promise;
  }
  expect(used).toEqual(["plan", "default"]);
  expect(events.filter((e) => e.type === "settings")).toEqual([
    { type: "settings", settings: { mode: "default" }, pending: { mode: "plan" } },
    { type: "settings", settings: { mode: "plan" } },
    { type: "settings", settings: { mode: "default" } },
  ]);
  const risks = events.flatMap((e) => (e.type === "request_open" ? [e.request.risk] : []));
  expect(risks).toEqual(["decision", "guarded", "decision", "decision", "guarded", "decision"]);
  await s.stop();
});
it("carries out an approved plan in the mode the person chose while it waited", async () => {
  const used: unknown[] = [];
  const settings: AgentEventBody[] = [];
  const answers: unknown[] = [];
  let step = Promise.withResolvers<void>();
  const b = createClaudeSdkBackend({
    credential: { kind: "api_key", read: async () => "fixture" },
    configDirs,
    query: ({ options }) => ({
      async interrupt() {},
      close() {},
      async *[Symbol.asyncIterator]() {
        used.push(options?.permissionMode);
        if (used.length === 1) {
          // The engine plans by itself. Without a mode in the answer it would go back to auto.
          yield { type: "system", subtype: "status", status: null, permissionMode: "plan" };
          const { signal } = new AbortController();
          const info = { signal, toolUseID: "t", requestId: "r" };
          answers.push(await options?.canUseTool?.("ExitPlanMode", { plan: "x" }, info));
          yield { type: "system", subtype: "status", status: null, permissionMode: "default" };
        }
        yield { type: "result", subtype: "success" };
        yield { type: "system", subtype: "session_state_changed", state: "idle" };
      },
    }),
  });
  const s = b.start(
    { ...fixtureSpec("plain_turn"), settings: { mode: "auto" } },
    {
      ids: systemIds,
      clock: systemClock,
      emit(e) {
        if (e.type === "settings") settings.push(e);
        if (e.type === "request_open") {
          for (const chosen of [{ mode: "acceptEdits" }, { effort: "low" }, { mode: "default" }])
            s.dispatch({ op: "configure", settings: chosen });
          const decision = { kind: "allow", scope: "once" } as const;
          s.dispatch({ op: "respond", requestKey: e.request.requestKey, decision });
        }
        if (e.type === "session_ready" || e.type === "turn_ended") step.resolve();
        if (e.type === "session_exited") step.reject(new Error(e.reason));
      },
    },
  );
  await step.promise;
  for (const clientId of ["1", "2"]) {
    step = Promise.withResolvers<void>();
    s.dispatch({ op: "send", clientId, content: [{ type: "text", text: "go" }] });
    await step.promise;
  }
  expect(answers).toMatchObject([
    {
      behavior: "allow",
      updatedPermissions: [{ type: "setMode", mode: "default", destination: "session" }],
    },
  ]);
  expect(settings.slice(-2)).toEqual([
    { type: "settings", settings: { mode: "default" }, pending: { effort: "low" } },
    { type: "settings", settings: { mode: "default", effort: "low" } },
  ]);
  expect(used).toEqual(["auto", "default"]);
  await s.stop();
});
