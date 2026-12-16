import { readFileSync } from "node:fs";
import { vitestApi } from "@keel-kit/contract-kit/vitest";
import { describeCatalogConformance } from "@keel-kit/copy/testing";
import { uiRules } from "@keel-kit/ui-guard";
import { expect, it } from "vitest";
import { createClientHealth, defineHealth, healthCopy, reduceStack } from "../src/index.ts";
import { createReportParser } from "../src/server.ts";
import { fakeHealthEnv } from "../src/testing/env.ts";
import { memoryReportStore } from "../src/testing/report-store.ts";
import { describeReportStoreConformance, STACK_FIXTURES } from "../src/testing.ts";
import { installHealth } from "../src/web.ts";

describeReportStoreConformance(memoryReportStore, vitestApi);
const spec = defineHealth({ breadcrumbs: ["open"], invariants: [] });
it("reduces stacks and enforces the same vocabulary on ingest", async () => {
  for (const f of STACK_FIXTURES) expect(reduceStack(f.input)).toEqual(f.output);
  const env = fakeHealthEnv(),
    h = createClientHealth(spec, env);
  h.breadcrumb("open", { bad: "private details", count: 1 });
  const e = new Error("private details");
  e.stack = STACK_FIXTURES[1].input;
  h.captureError("window-error", e);
  await h.flush();
  const r = env.reports[0],
    parse = createReportParser(spec);
  expect(JSON.stringify(r)).not.toContain("private");
  expect(parse(r).ok).toBe(true);
  for (const patch of [
    { note: "text" },
    { device: { ...r?.device, other: 1 } },
    { breadcrumbs: [{ at: 0, name: "other", data: {} }] },
    { breadcrumbs: Array(201).fill(r?.breadcrumbs[0]) },
    { detail: Object.fromEntries(Array.from({ length: 13 }, (_, i) => [i, true])) },
  ])
    expect(parse({ ...r, ...patch }).ok).toBe(false);
  await h.report({ kind: "user", code: "problem", note: "details" });
  expect(parse(env.reports[1]).ok).toBe(true);
  expect(parse({ ...env.reports[1], note: "x".repeat(2001) }).ok).toBe(false);
});
it("retains only retryable deliveries and throttles a successful signature", async () => {
  for (const status of [200, 400, 503, 401, 429, 500, 0]) {
    const env = fakeHealthEnv();
    let n = 0;
    env.send = async () => {
      n++;
      if (status === 0) throw new Error();
      return status;
    };
    const h = createClientHealth(spec, env),
      report = () => h.report({ kind: "user", code: "problem" });
    await report();
    await env.clock.advance(30000);
    expect(n).toBe([200, 400, 503].includes(status) ? 1 : 2);
    if (status === 200) expect(await report()).toBe("skipped");
    h.dispose();
  }
});
it("uses the strict application profile", () => {
  const path = "react.tsx",
    text = readFileSync(new URL("../src/" + path, import.meta.url), "utf8");
  for (const rule of uiRules("app", { renderer: "ui-web" }))
    expect(rule.scan({ path, text }), rule.id).toEqual([]);
});

describeCatalogConformance(() => ({ namespaces: [healthCopy] }), vitestApi);

it("separates live runs, stale markers, sleeping tabs and visible stalls", async () => {
  const env = fakeHealthEnv(),
    h = createClientHealth(spec, env);
  const document = Object.assign(new EventTarget(), { hidden: false });
  let frame: FrameRequestCallback | undefined;
  const target = Object.assign(new EventTarget(), {
    document,
    requestAnimationFrame(fn: FrameRequestCallback) {
      frame = fn;
      return 1;
    },
    cancelAnimationFrame() {
      frame = undefined;
    },
  });
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- just the browser event and frame surface
  const win = target as unknown as Window;
  h.storage?.set("runs.old", "-70000");
  const stop = installHealth(h, { win }),
    other = installHealth(h, { win });
  expect(h.storage?.keys().filter((k) => k.startsWith("runs."))).toHaveLength(2);
  other();
  expect(h.storage?.keys().filter((k) => k.startsWith("runs."))).toHaveLength(1);
  target.dispatchEvent(new Event("hashchange"));
  await env.clock.advance(5000);
  frame?.(0);
  env.clock.set(8000);
  await env.clock.advance(0);
  document.hidden = true;
  document.dispatchEvent(new Event("visibilitychange"));
  await env.clock.advance(10000);
  stop();
  expect(env.reports.map((r) => r.code)).toEqual(["stale", "render", "beat"]);
  expect(env.reports.at(-1)?.breadcrumbs.map((b) => b.name)).toContain("route");
});
it("restores the newest twenty validated signatures after a restart", async () => {
  const env = fakeHealthEnv();
  const codes = Array.from({ length: 21 }, (_, i) => "case" + i);
  const vocabulary = defineHealth({ breadcrumbs: [], invariants: [], codes });
  const first = createClientHealth(vocabulary, { ...env, send: async () => 429 });
  for (const code of codes) await first.report({ kind: "user", code });
  first.dispose();
  const next = createClientHealth(vocabulary, env);
  await next.flush({ force: true });
  expect(env.reports.map((r) => r.code)).toEqual(codes.slice(1));
  next.dispose();
});
