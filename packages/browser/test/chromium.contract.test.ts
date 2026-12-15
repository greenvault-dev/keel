import { mkdtemp, readFile, realpath, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { systemClock } from "@keel-kit/base";
import { vitestApi } from "@keel-kit/contract-kit/vitest";
import { describeDriverConformance } from "@keel-kit/drive/testing";
import { Supervisor } from "@keel-kit/proc/supervisor";
import { chromium } from "playwright-core";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { WebDriver } from "../src/driver.ts";
import { createFence } from "../src/fence.ts";
import {
  attach,
  type BrowserSession,
  extensionPage,
  launch,
  launchProfile,
  lockProfile,
  measure,
  startTrace,
} from "../src/index.ts";
import { launchPdfRenderer, type PdfRequest } from "../src/pdf.ts";
import { connectRenderer, serveRenderer } from "../src/pdf-sidecar.ts";
import { describePageConformance } from "../src/testing.ts";

describe.runIf(process.env.KEEL_BROWSER_TEST === "1")("local Chromium", () => {
  let dir: string, extension: string, root: BrowserSession;
  const options = {
    env: { HOME: process.env.HOME ?? "", PATH: process.env.PATH ?? "" },
    switches: ["offline-except-loopback"] as const,
  };
  const fresh = async () => mkdtemp(join(dir, "case-"));
  beforeAll(async () => {
    dir = await realpath(await mkdtemp(join(tmpdir(), "web-")));
    extension = await fresh();
    await writeFile(
      join(extension, "manifest.json"),
      JSON.stringify({
        name: "fixture",
        manifest_version: 3,
        version: "1.0",
        background: { service_worker: "worker.js" },
      }),
    );
    await writeFile(join(extension, "worker.js"), "");
    await writeFile(join(extension, "panel.html"), "<title>Panel</title>");
    const r = await launch({ ...options, cdpPort: "auto" });
    if (!r.ok) throw r.error;
    root = r.value;
  }, 15000);
  afterAll(async () => {
    await root?.close();
    if (dir) await rm(dir, { recursive: true, force: true });
  });
  describePageConformance(() => root.context.newPage(), vitestApi, { label: "Chromium" });
  describeDriverConformance(
    async () => {
      const r = await launch({ ...options, extensions: [extension] });
      if (!r.ok) throw r.error;
      const s = r.value;
      try {
        await s.context.route("**/*", (route) =>
          route.fulfill({
            contentType: "text/html",
            body: "<h1>Ready</h1><script>console.log('ready')</script>",
          }),
        );
        await s.page.goto("http://127.0.0.1/");
        const scratch = await fresh();
        return {
          driver: WebDriver.from(s, scratch),
          scratch,
          met: { kind: "text", text: "Ready" },
          unmet: { kind: "text", text: "Missing" },
        };
      } catch (e) {
        await s.close();
        throw e;
      }
    },
    vitestApi,
    { label: "WebDriver", timeoutMs: 20000 },
  );
  it("registers the launched group with the supervisor", async () => {
    const scratch = await fresh();
    const r = await Supervisor.start({
      session: "fixture",
      stateDir: scratch,
      deps: { types: [], ownerPid: process.pid, env: options.env },
    });
    if (!r.ok) throw r.error;
    try {
      const driver = await WebDriver.start({ ...options, scratch, owner: r.value });
      if (!driver.ok) throw driver.error;
      try {
        expect((await driver.value.state()).pid).toBeGreaterThan(1);
        expect((await r.value.cleanup()).items).toContainEqual({
          what: "process browser",
          outcome: "stopped",
        });
      } finally {
        await driver.value.close();
      }
    } finally {
      r.value.detach();
    }
  }, 15000);
  it("retires a stuck context and shares one replacement between two callers", async () => {
    let launches = 0;
    const renderer = await launchPdfRenderer({
      launch: {
        ...options,
        engine: {
          launch: async (o) => {
            const b = await chromium.launch(o);
            if (++launches === 1) {
              const create = b.newContext.bind(b);
              b.newContext = async (opts) => {
                const ctx = await create(opts);
                ctx.close = () => new Promise<void>(() => {});
                return ctx;
              };
            }
            return b;
          },
          launchPersistentContext: chromium.launchPersistentContext.bind(chromium),
          connectOverCDP: chromium.connectOverCDP.bind(chromium),
        },
      },
      maxConcurrent: 2,
      maxQueued: 0,
      closeTimeoutMs: 500,
    });
    const print = () =>
      renderer.pdf({
        html: "<p>Ready</p>",
        paper: "css",
        locale: "en",
        timeZone: "UTC",
        maxBytes: 200000,
        timeoutMs: 8000,
      });
    try {
      expect((await print()).ok).toBe(true);
      expect((await Promise.all([print(), print()])).map((r) => r.ok)).toEqual([true, true]);
      expect(launches).toBe(2);
    } finally {
      await renderer.close();
    }
  }, 20000);
  it("attaches, detaches and leaves the original tab usable", async () => {
    const a = await attach(root.cdpEndpoint ?? "", {
      timeoutMs: 5000,
      pick: (p) => p.url() === root.page.url(),
    });
    if (!a.ok) throw a.error;
    expect(a.value.owned).toBe(false);
    await a.value.close();
    await root.page.setContent("<h1 id='label'>Here</h1>");
    expect(
      await measure(root.page, [{ by: "id", id: "label" }], { probes: ["font-size"] }),
    ).toMatchObject({ value: [{ visible: true, text: "Here", metrics: { "font-size": 32 } }] });
  });
  it("drives accessible targets and reads the resulting state", async () => {
    const r = await launch(options);
    if (!r.ok) throw r.error;
    const driver = WebDriver.from(r.value, await fresh());
    try {
      await r.value.page.setContent(
        "<label>Entry<input></label><button onclick=\"document.querySelector('output').textContent=document.querySelector('input').value\">Apply</button><output></output>",
      );
      expect(await driver.type("first", { into: { by: "label", label: "Entry" } })).toMatchObject({
        value: { value: "first" },
      });
      expect(await driver.type("second", { via: "keys", replace: true })).toMatchObject({
        value: { value: "second" },
      });
      expect(await driver.tap({ by: "role", role: "button", name: "Apply" })).toMatchObject({
        value: { landing: "verified" },
      });
      expect(await driver.wait({ kind: "text", text: "second" }, { timeoutMs: 500 })).toMatchObject(
        { ok: true },
      );
      expect(JSON.stringify(await driver.tree())).toContain("Apply");
    } finally {
      await driver.close();
    }
  });
  it("locks a profile and opens its extension panel", async () => {
    const path = await fresh();
    const lock = lockProfile(path);
    if (!lock.ok) throw lock.error;
    expect(lockProfile(path)).toMatchObject({ error: { kind: "PROFILE_LOCKED" } });
    const session = await launchProfile(path, {
      ...options,
      lock: lock.value,
      extensions: [extension],
    });
    if (!session.ok) throw session.error;
    try {
      const panel = await extensionPage(session.value, extension, "panel.html");
      if (!panel.ok) throw panel.error;
      expect(await panel.value.title()).toBe("Panel");
      const driver = WebDriver.from(session.value, await fresh());
      const first = driver.close();
      const second = await driver.close();
      expect(second).toEqual({ items: [], complete: true });
      expect(panel.value.isClosed()).toBe(true);
      expect(lock.value.heartbeat()).toBe(false);
      expect((await first).items).toEqual([{ what: "browser", outcome: "stopped" }]);
    } finally {
      await session.value.close();
    }
    const next = lockProfile(path);
    if (!next.ok) throw next.error;
    next.value.release();
  }, 15000);
  it("removes its own fence and saves a redacted trace", async () => {
    const p = root.page;
    const fence = createFence({ forbidden: [/blocked/] }, { clock: systemClock });
    await p.route("**/*", (route) =>
      route.fulfill({
        headers: { "set-cookie": "sample=concealed", "server-timing": "load;dur=3" },
        contentType: "text/html",
        body: "<p>Ready</p>",
      }),
    );
    const uninstall = await fence.install(p);
    const url = "http://127.0.0.1/blocked?q=concealed";
    await expect(p.goto(url)).rejects.toThrow();
    await uninstall();
    expect(fence.hits[0]?.url).not.toContain("concealed");
    await p.setExtraHTTPHeaders({ authorization: "concealed", cookie: "sample=concealed" });
    const trace = await startTrace(root.context, { dir, name: "capture" });
    await p.goto(url);
    const file = await trace.stop();
    expect((await stat(file.path)).mode & 0o777).toBe(0o600);
    expect(await readFile(file.path, "utf8")).not.toContain("concealed");
    await root.recorder.flush();
    const request = root.recorder.requests.at(-1);
    expect(request?.status).toBe(200);
    expect(request?.endedAt).toBeDefined();
    expect(root.recorder.timings.get(request?.mark ?? 0)).toEqual([{ name: "load", duration: 3 }]);
  });
  it("prints offline over the socket with bounded work", async () => {
    const renderer = await launchPdfRenderer({
      launch: options,
      maxConcurrent: 1,
      maxQueued: 0,
      closeTimeoutMs: 2000,
    });
    const path = join(dir, "s");
    const server = await serveRenderer(path, renderer);
    const client = connectRenderer(path);
    const r: PdfRequest = {
      html: '<img src="https://example.com/image"><iframe src="https://example.com/frame"></iframe><script src="https://example.com/code"></script><img src="file:///absent"><p style="break-before:page">Next</p>',
      locale: "en",
      timeZone: "UTC",
      paper: "css",
      css: "@page {size:A4;margin:2cm}",
      footer: { text: "Page", fromPage: 2 },
      maxBytes: 200000,
      timeoutMs: 8000,
    };
    try {
      expect(await client.health()).toBe(true);
      const first = renderer.pdf(r);
      expect(await renderer.pdf(r)).toMatchObject({ error: { kind: "busy" } });
      expect(await first).toMatchObject({ ok: true });
      const printed = await client.pdf(r);
      if (!printed.ok) throw printed.error;
      expect(printed.value.pages).toBe(2);
      expect(printed.value.blockedRequests).toBeGreaterThanOrEqual(4);
      expect(await client.pdf({ ...r, maxBytes: 1 })).toMatchObject({
        error: { kind: "too_large" },
      });
      expect(await renderer.pdf({ ...r, timeoutMs: 0 })).toMatchObject({
        error: { kind: "pdf_timeout" },
      });
      expect(await renderer.pdf(r, AbortSignal.abort())).toMatchObject({
        error: { kind: "aborted" },
      });
    } finally {
      await client.close();
      await server.close();
      await renderer.close();
    }
    expect(await renderer.pdf(r)).toMatchObject({ error: { kind: "closed" } });
  }, 20000);
});
