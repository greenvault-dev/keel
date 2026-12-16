import { readFileSync } from "node:fs";
import { CLAUDE_TOOLS } from "@keel-kit/agent-claude-wire";
import { fixtureHandle, fixtureSpec } from "@keel-kit/agent-claude-wire/testing";
import {
  checkEventInvariants,
  checkSnapshot,
  createReplaySpawner,
  type RecordedLine,
} from "@keel-kit/agent-conformance";
import { systemClock, systemIds } from "@keel-kit/base";
import { readPin } from "@keel-kit/cli-pin";
import { expect, it } from "vitest";
import { backend } from "../src/backend.ts";
import { buildArgv, pin } from "../src/index.ts";
import { type Observation, snapshot } from "../src/probe.ts";
import { claudeDialect } from "../src/testing.ts";

it("checks observed binary, catalog, generated controls and capture against one pin", () => {
  const observation: Observation = JSON.parse(
    readFileSync(new URL("observation.json", import.meta.url), "utf8"),
  );
  const { version } = readPin(pin);
  expect(observation.version).toBe(version);
  expect(readFileSync(new URL("plain.json", import.meta.url), "utf8")).toContain(version);
  expect(observation.tools.filter((name) => !CLAUDE_TOOLS.some((t) => t.name === name))).toEqual(
    [],
  );
  expect(
    checkSnapshot({
      file: new URL("../contract.json", import.meta.url),
      live: snapshot(observation),
      env: {},
    }),
  ).toEqual({ ok: true, value: { written: false } });
});
it("replays scrubbed interactive engine frames through the adapter", async () => {
  const { lines }: { lines: RecordedLine[] } = JSON.parse(
    readFileSync(new URL("plain.json", import.meta.url), "utf8"),
  );
  const b = backend(
    {
      entrypoint: "fixture",
      spawner: createReplaySpawner(() => ({ lines, dialect: claudeDialect })),
    },
    () => "replay",
  );
  const events: unknown[] = [];
  const done = Promise.withResolvers<string>();
  const s = b.start(
    { ...fixtureSpec("plain_turn"), handle: fixtureHandle, mcp: { strict: {} } },
    {
      ids: systemIds,
      clock: systemClock,
      emit(e) {
        events.push(e);
        if (e.type === "session_ready")
          void s.control
            .request("get_settings", {})
            .then(() =>
              s.dispatch({ op: "send", clientId: "c", content: [{ type: "text", text: "ping" }] }),
            );
        if (e.type === "turn_ended") done.resolve(e.outcome);
        if (e.type === "session_exited") done.resolve(e.reason);
      },
    },
  );
  expect(await done.promise).toBe("completed");
  await s.stop();
  expect(checkEventInvariants(events)).toEqual([]);
});
it("keeps inherit clean, sends explicit empty selectors and keeps MCP secrets off argv", () => {
  const s = fixtureSpec("plain_turn");
  const base = buildArgv(s);
  for (const flag of [
    "-p",
    "--tools",
    "--allowedTools",
    "--strict-mcp-config",
    "--setting-sources",
    "--append-system-prompt",
  ])
    expect(base).not.toContain(flag);
  const args = buildArgv({
    ...s,
    tools: { only: { allow: [] } },
    settingSources: [],
    mcp: {
      strict: {
        example: {
          transport: "http",
          url: "https://example.com",
          headers: { authorization: "private" },
        },
      },
    },
    limits: { maxTurns: 1 },
    systemPromptAppend: "extra",
  });
  expect(args.slice(base.length)).toEqual([
    "--setting-sources",
    "",
    "--strict-mcp-config",
    "--await-initialize",
    "--append-system-prompt",
    "extra",
    "--max-turns",
    "1",
    "--tools",
    "",
  ]);
});
it("rejects policy bypass before resolving or spawning the engine", async () => {
  let resolved = false;
  const b = backend(
    {
      entrypoint: "fixture",
      settings: { permissions: { allow: ["Bash"] } },
      spawner: createReplaySpawner(() => ({ lines: [] })),
    },
    () => {
      resolved = true;
      return "fixture";
    },
  );
  const done = Promise.withResolvers<string>();
  b.start(fixtureSpec("plain_turn"), {
    ids: systemIds,
    clock: systemClock,
    emit(e) {
      if (e.type === "session_exited") done.resolve(e.reason);
    },
  });
  expect(await done.promise).toBe("spec_rejected");
  expect(resolved).toBe(false);
});
