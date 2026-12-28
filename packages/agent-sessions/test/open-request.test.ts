import type { Decision, Settled, ToolCall } from "@keel-kit/agent-contract";
import {
  createScriptedBackend,
  SCRIPTED_CAPABILITIES,
  type TurnStep,
} from "@keel-kit/agent-contract/testing/backend";
import { applyEvents, emptyTranscript } from "@keel-kit/agent-contract/transcript";
import { expect, it } from "vitest";
import { byMode, denyAll, type ManagerOptions, type PolicyVerdict } from "../src/index.ts";
import { type Harness, setup } from "./setup.ts";

const shell: ToolCall = { name: "Bash", family: "shell", input: null };
const allow: Decision = { kind: "allow", scope: "once" };
const never: PolicyVerdict = { verdict: "deny", message: "Never here." };

/** A chat in the mode `ask` with an open question; `next` is what the policy says in the mode `other`. */
async function asked(
  next: () => PolicyVerdict | Promise<PolicyVerdict>,
  step: TurnStep = { tool: shell, ask: true },
  o: Partial<ManagerOptions> = {},
) {
  const h = await setup([], {
    backend: createScriptedBackend({
      capabilities: { ...SCRIPTED_CAPABILITIES, hostPolicy: {} },
      scripts: [{ turns: [{ steps: [step] }] }],
    }),
    modes: { ids: ["ask", "other", "never"], start: "ask" },
    policy: byMode({ ask: () => ({ verdict: "ask" }), other: next, never: () => never }, denyAll),
    requestTimeoutMs: {},
    ...o,
  });
  await h.start();
  expect(h.manager.phase("k")).toBe("needs_input");
  return h;
}
const change = (h: Harness, mode: string) =>
  h.manager.dispatch("k", { op: "configure", settings: { mode } });
const answer = (h: Harness, decision: Decision) =>
  h.manager.dispatch("k", { op: "respond", requestKey: h.requestKey(), decision });
async function transcript(h: Harness) {
  const { entries } = await h.log.read("k", 0, { limit: 100, maxBytes: 100_000 });
  const t = applyEvents(emptyTranscript(), entries);
  return {
    phase: t.phase,
    request: [...t.requests.values()][0],
    tool: [...t.items.values()].find((i) => i.kind === "tool")?.status,
  };
}
const down = () => {
  throw new Error("down");
};
const denied = { state: "answered", by: "policy", decision: { kind: "deny" } };

it.each(["guarded", "decision"] as const)(
  "closes an open question that the new mode forbids, rated %s",
  async (risk) => {
    const h = await asked(() => never, { tool: shell, ask: true, risk });
    expect(await change(h, "other")).toEqual({ status: "ok" });
    expect(await answer(h, allow)).toMatchObject({ status: "refused" });
    await h.clock.advance(0);
    const after = await transcript(h);
    expect(after).toMatchObject({ phase: "idle", tool: "denied", request: denied });
    expect(after.request).not.toHaveProperty("unasked");
  },
);

it.each([
  ["allow", "guarded", "policy"],
  ["allow", "decision", "person"],
  ["ask", "guarded", "person"],
] as const)("after a change to a mode that says %s to a %s call the %s answers", async (...c) => {
  const [verdict, risk, by] = c;
  const h = await asked(() => ({ verdict }), { tool: shell, ask: true, risk });
  await change(h, "other");
  await h.clock.advance(0);
  if (by === "person") {
    expect(h.manager.phase("k")).toBe("needs_input");
    expect(await answer(h, allow)).toEqual({ status: "ok" });
    await h.clock.advance(0);
  }
  expect(await transcript(h)).toMatchObject({ tool: "completed", request: { by } });
});

it("holds the person's allow for the verdict of the last mode, and never a refusal", async () => {
  const thinking = Promise.withResolvers<PolicyVerdict>();
  const h = await asked(() => thinking.promise);
  await change(h, "other");
  let settled: Settled | undefined;
  const waiting = answer(h, allow).then((s) => {
    settled = s;
  });
  await h.clock.advance(0);
  expect(settled).toBeUndefined();
  await change(h, "never");
  thinking.resolve({ verdict: "allow" });
  await waiting;
  expect(settled).toMatchObject({ status: "refused", message: "Never here." });
  await h.clock.advance(0);
  expect(await transcript(h)).toMatchObject({ tool: "denied", request: denied });

  const other = await asked(() => new Promise(() => {}));
  await change(other, "other");
  expect(await answer(other, { kind: "deny", message: "No" })).toEqual({ status: "ok" });
  await other.clock.advance(0);
  expect(await transcript(other)).toMatchObject({ tool: "denied", request: { by: "person" } });
});

it("lets the person's own allow through once the new mode allows the call", async () => {
  const thinking = Promise.withResolvers<PolicyVerdict>();
  const h = await asked(() => thinking.promise);
  await change(h, "other");
  const waiting = answer(h, allow);
  thinking.resolve({ verdict: "allow" });
  expect(await waiting).toEqual({ status: "ok" });
  await h.clock.advance(0);
  expect(await transcript(h)).toMatchObject({ tool: "completed", request: { by: "person" } });
});

it("denies an open question whose policy throws or takes too long", async () => {
  for (const next of [down, () => new Promise<PolicyVerdict>(() => {})]) {
    const h = await asked(next, undefined, { policyTimeoutMs: 40 });
    await change(h, "other");
    const waiting = answer(h, allow);
    await h.clock.advance(40);
    expect(await waiting).toMatchObject({ status: "refused" });
    expect(await transcript(h)).toMatchObject({ tool: "denied", request: denied });
  }
});

it("leaves a question to the person and a request to its owner", async () => {
  const question = { id: "q", prompt: "What?", allowOther: true, multiSelect: false, options: [] };
  const h = await asked(() => never, { question: [question] });
  await change(h, "other");
  await h.clock.advance(0);
  expect(h.manager.phase("k")).toBe("needs_input");

  const owned = await asked(() => never, undefined, { ownsRequest: () => true });
  await change(owned, "other");
  await owned.clock.advance(0);
  expect(owned.manager.phase("k")).toBe("needs_input");
  expect(await owned.manager.ownerRespond("k", owned.requestKey(), allow)).toEqual({
    status: "ok",
  });
});

it.each(["interrupt", "stop"] as const)(
  "runs nothing after an %s while the policy is thinking about an open question",
  async (how) => {
    const h = await asked(() => new Promise(() => {}));
    await change(h, "other");
    const waiting = answer(h, allow);
    const done =
      how === "stop" ? h.manager.stop("k") : h.manager.dispatch("k", { op: "interrupt" });
    await h.clock.advance(0);
    await done;
    expect(await waiting).toMatchObject({ status: "refused" });
    const { tool, request } = await transcript(h);
    expect(tool).toBe("cancelled");
    expect(request?.decision).toBeUndefined();
  },
);
