import { type AgentBackend, HistoryFailures, type StartSpec } from "@keel-kit/agent-contract";
import {
  createScriptedBackend,
  SCRIPTED_CAPABILITIES,
  type ScriptedBackend,
  type TurnStep,
} from "@keel-kit/agent-contract/testing/backend";
import { err } from "@keel-kit/result";
import { expect, it } from "vitest";
import type { ManagerOptions } from "../src/index.ts";
import { memorySessionStore } from "../src/testing/session-store.ts";
import { setup } from "./setup.ts";

/** An engine that, like the real ones, writes a session down with its first answer and resumes nothing else. */
function engine(first: readonly TurnStep[] = [], mintHandle = true) {
  const inner: ScriptedBackend = createScriptedBackend({
    capabilities: { ...SCRIPTED_CAPABILITIES, mintHandle },
    scripts: [{ turns: [{ steps: first }] }, {}],
    history: { kept: [] },
  });
  const known = (handle: string) =>
    handle === "kept" ||
    inner.stored.get(handle)?.some((b) => b.type === "item_final" && b.text !== undefined) === true;
  const backend: AgentBackend = {
    ...inner,
    start(spec, deps) {
      if (spec.resume === undefined || known(spec.resume)) return inner.start(spec, deps);
      return inner.start({ ...spec, resume: "lost" }, deps);
    },
    async readHistory(handle, o) {
      if (!known(handle)) return err(HistoryFailures.make("not_found", "Unknown"));
      return inner.readHistory?.(handle, o) ?? err(HistoryFailures.make("unreadable", "None"));
    },
  };
  return { backend, starts: inner.starts };
}
const read = { op: "configure", settings: { mode: "read" } } as const;
const base = {
  cwd: "workspace",
  tools: "inherit",
  settingSources: "inherit",
  plugins: "inherit",
  mcp: "inherit",
  writeFence: "none",
  env: "inherit",
} satisfies StartSpec;

it.each([
  ["a minted handle", true, {}],
  ["the engine's own handle", false, {}],
  ["a fork", true, { resume: "kept", fork: true }],
] as const)(
  "answers after a mode was chosen in a new chat and the session stopped: %s",
  async (_, mint, extra) => {
    const e = engine([], mint);
    const store = memorySessionStore();
    const o: Partial<ManagerOptions> = {
      backend: e.backend,
      store,
      specFor: () => ({ ...base, ...extra }),
    };
    const h = await setup([], o);
    const chosen = h.manager.dispatch("k", read);
    await h.clock.advance(0);
    expect(await chosen).toEqual({ status: "ok" });
    const first = await store.load("k");
    expect(first).toMatchObject({ provisional: true, settings: { mode: "read" } });
    await h.manager.stop("k");

    expect(await h.start()).toMatchObject({ status: "ok" });
    const { resume, handle, settings } = e.starts[1] ?? {};
    expect(resume).toBe("resume" in extra ? extra.resume : undefined);
    expect(handle).not.toBe(first?.handle);
    expect(settings).toEqual({ mode: "read" });
    const next = await store.load("k");
    expect(next).toEqual({ handle: expect.any(String), settings: { mode: "read" } });

    // Once an answer is there, another manager resumes it.
    await h.manager.stop("k");
    const later = await setup([], o);
    expect(await later.start("two")).toMatchObject({ status: "ok" });
    expect(e.starts[2]).toMatchObject({ resume: next?.handle, settings: { mode: "read" } });
  },
);

it.each([
  ["with a transcript", [{ text: "So" }, { crash: "lost" }], true],
  ["without one", [{ crash: "lost" }], false],
] as const)("goes on after a crash in the first answer %s", async (_, steps, resumes) => {
  const e = engine(steps);
  const store = memorySessionStore();
  const h = await setup([], { backend: e.backend, store });
  await h.start();
  expect(h.manager.phase("k")).toBe("idle");
  expect(e.starts).toHaveLength(2);
  expect(e.starts[1]?.resume).toBe(resumes ? e.starts[0]?.handle : undefined);
  expect(await h.start("two")).toMatchObject({ status: "ok" });
  expect(await store.load("k")).not.toHaveProperty("provisional");
});

it.each([true, false])(
  "resumes a provisional record when nobody can say it is unknown: history %s",
  async (history) => {
    const inner = createScriptedBackend({
      capabilities: { ...SCRIPTED_CAPABILITIES, history },
      scripts: [{}],
      history: { h: [] },
    });
    const backend: AgentBackend = history
      ? { ...inner, readHistory: async () => err(HistoryFailures.make("unreadable", "Broken")) }
      : inner;
    const store = memorySessionStore();
    await store.save("k", { handle: "h", provisional: true });
    const h = await setup([], { backend, store });
    expect(await h.start()).toMatchObject({ status: "ok" });
    expect(inner.starts[0]?.resume).toBe("h");
  },
);

it.each([true, false])(
  "starts anew when the engine rejects a provisional handle without a history: accepted %s",
  async (accepted) => {
    const rejected = { exit: { reason: "spec_rejected" } } as const;
    const backend = createScriptedBackend({
      capabilities: { ...SCRIPTED_CAPABILITIES, history: false },
      scripts: accepted ? [{}] : [rejected],
    });
    const store = memorySessionStore();
    const record = { handle: "h", provisional: true, settings: { mode: "read" } } as const;
    await store.save("k", record);
    const h = await setup([], { backend, store });
    expect(await h.start()).toMatchObject({ status: accepted ? "ok" : "refused" });
    expect(backend.starts[0]).toMatchObject({ resume: "h" });
    expect(backend.starts.at(-1)).not.toHaveProperty("resume");
    // A rejection that has another cause leaves the old handle, which may hold a first message.
    if (!accepted) expect(await store.load("k")).toEqual(record);
    expect(h.seen.filter((b) => b.type === "session_exited")).toHaveLength(accepted ? 0 : 1);
  },
);
