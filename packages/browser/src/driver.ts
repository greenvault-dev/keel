import { existsSync } from "node:fs";
import { type Clock, errorCode, sleep, systemClock } from "@keel-kit/base";
import {
  type A11yNode,
  type Artifact,
  checkPoint,
  checkTimeout,
  DEFAULT_TIMEOUT_MS,
  type DriveFailure,
  DriveFailures,
  type Driver,
  type Locator,
  type LogEntry,
  type Measurement,
  type Point,
  type RequestEntry,
  type SessionState,
  type TapReport,
  type TeardownReport,
  unsupported,
  VERBS,
  type Verb,
} from "@keel-kit/drive";
import { LEVELS } from "@keel-kit/log";
import { createRedactor, redactUrl } from "@keel-kit/log/redact";
import { boundedExec, processClaim, readProcs } from "@keel-kit/proc";
import type { Supervisor } from "@keel-kit/proc/supervisor";
import { err, ok, type Result } from "@keel-kit/result";
import type { Page } from "playwright-core";
import { output, shot, startTrace, type Trace } from "./capture.ts";
import { fail } from "./errors.ts";
import { type BrowserSession, type LaunchOptions, launch } from "./launch.ts";
import { invalid, locate, measure, waitFor } from "./page.ts";

type Answer<T> = Promise<Result<T, DriveFailure>>;
type Start = LaunchOptions & {
  url?: string;
  scratch: string;
  owner: Pick<Supervisor<string>, "claim">;
};
async function claim(page: Page, o: Start): Promise<number> {
  const browser = page.context().browser();
  if (!browser) throw new Error("Missing browser");
  const cdp = await browser.newBrowserCDPSession();
  try {
    const pid = (await cdp.send("SystemInfo.getProcessInfo")).processInfo.find(
      (p) => p.type === "browser",
    )?.id;
    const row = (await readProcs(boundedExec({ env: o.env, clock: o.clock ?? systemClock }))).find(
      (p) => p.pid === pid,
    );
    if (!row || row.pid !== row.pgid || row.ppid !== process.pid)
      throw new Error("Unverified browser group");
    await o.owner.claim(processClaim("browser", row, row.cmd, []));
    return row.pid;
  } finally {
    await cdp.detach();
  }
}

export class WebDriver implements Driver {
  readonly kind = "web" as const;
  readonly capabilities: ReadonlySet<Verb> = new Set(VERBS.filter((v) => v !== "pinch"));
  private readonly session: BrowserSession;
  private readonly scratch: string;
  private readonly clock: Clock;
  private closing: Promise<TeardownReport> | undefined;
  private tracing: Trace | undefined;
  private counter = 0;
  private readonly files = new Set<string>();
  private pid: number | undefined;
  private constructor(s: BrowserSession, scratch: string, clock: Clock) {
    this.session = s;
    this.scratch = scratch;
    this.clock = clock;
  }
  static from(s: BrowserSession, scratch: string, clock: Clock = systemClock): WebDriver {
    return new WebDriver(s, scratch, clock);
  }
  static async start(o: Start): Answer<WebDriver> {
    const r = await launch(o);
    if (!r.ok) return r;
    const driver = WebDriver.from(r.value, o.scratch, o.clock);
    try {
      driver.pid = await claim(r.value.page, o);
      if (o.url) {
        const opened = await driver.open({ url: o.url });
        if (!opened.ok) {
          await driver.close();
          return opened;
        }
      }
      return ok(driver);
    } catch {
      await driver.close();
      return fail("LAUNCH_FAILED", "Cannot register browser ownership");
    }
  }
  private async run<T>(fn: (p: Page) => Answer<T>): Answer<T> {
    if (this.closing !== undefined || this.session.page.isClosed())
      return fail("USAGE", "Session closed");
    try {
      return await fn(this.session.page);
    } catch (e) {
      if (DriveFailures.is(e)) return err(e);
      if (errorCode(e) === "EEXIST") return fail("USAGE", "Artifact already exists");
      return fail(
        "TARGET_NOT_FOUND",
        "Browser action failed",
        "Inspect the page and check the target",
      );
    }
  }
  open(to: Parameters<Driver["open"]>[0]): Answer<{ pid?: number }> {
    return this.run(async (p) => {
      if (!("url" in to)) return fail("USAGE", "Expected a URL");
      await p.goto(to.url, { timeout: DEFAULT_TIMEOUT_MS.web });
      return ok(this.pid ? { pid: this.pid } : {});
    });
  }
  tap(at: Locator, o: { holdMs?: number } = {}): Answer<TapReport> {
    return this.run<TapReport>(async (p) => {
      const bad = invalid(at);
      if (bad) return err(bad);
      const delay = o.holdMs ?? 0;
      const invalidDelay = checkTimeout(delay);
      if (invalidDelay) return err(invalidDelay);
      if (at.by === "point") {
        await p.mouse.click(at.at.x, at.at.y, { delay });
        return ok({ at: at.at, landing: "unverified" });
      }
      const el = locate(p, at);
      if (!(await el.isVisible())) return fail("TARGET_NOT_FOUND", "Target is not visible");
      await el.scrollIntoViewIfNeeded({ timeout: DEFAULT_TIMEOUT_MS.web });
      const rect = await el.boundingBox();
      if (!rect) return fail("TARGET_NOT_FOUND", "Missing target bounds");
      const x = rect.width / 2,
        y = rect.height / 2;
      if (
        !(await el.evaluate((e) => {
          const b = e.getBoundingClientRect();
          return e.contains(document.elementFromPoint(b.x + b.width / 2, b.y + b.height / 2));
        }))
      )
        return fail("TARGET_COVERED", "The target centre is covered");
      await el.click({ delay, timeout: DEFAULT_TIMEOUT_MS.web });
      return ok({ at: { unit: "css", x: rect.x + x, y: rect.y + y }, landing: "verified" });
    });
  }
  drag(from: Point, to: Point, o: Parameters<Driver["drag"]>[2] = {}): Answer<void> {
    return this.run(async (p) => {
      const bad = checkPoint("web", from) ?? checkPoint("web", to);
      if (bad) return err(bad);
      for (const duration of [o.pressMs, o.ms, o.holdMs]) {
        const problem = checkTimeout(duration ?? 0);
        if (problem) return err(problem);
      }
      await p.mouse.move(from.x, from.y);
      await p.mouse.down();
      try {
        if (o.pressMs) await sleep(o.pressMs, { clock: this.clock });
        const steps = Math.max(1, Math.ceil((o.ms ?? 0) / 16));
        const start = this.clock.now();
        for (let i = 1; i <= steps; i++) {
          const delay = start + ((o.ms ?? 0) * i) / steps - this.clock.now();
          if (delay > 0) await sleep(delay, { clock: this.clock });
          await p.mouse.move(
            from.x + ((to.x - from.x) * i) / steps,
            from.y + ((to.y - from.y) * i) / steps,
          );
        }
        if (o.holdMs) await sleep(o.holdMs, { clock: this.clock });
      } finally {
        await p.mouse.up();
      }
      return ok(undefined);
    });
  }
  async pinch(..._args: Parameters<Driver["pinch"]>): Answer<void> {
    return unsupported("pinch", this);
  }
  type(text: string, o: Parameters<Driver["type"]>[1] = {}): Answer<{ value?: string }> {
    return this.run(async (p) => {
      if (o.into) {
        const bad = invalid(o.into);
        if (bad) return err(bad);
        if (o.into.by === "point") await p.mouse.click(o.into.at.x, o.into.at.y);
        else {
          const el = locate(p, o.into);
          if (!(await el.isVisible())) return fail("TARGET_NOT_FOUND", "No input at this locator");
          await el.focus({ timeout: DEFAULT_TIMEOUT_MS.web });
        }
      }
      const focused = p.locator(":focus").first();
      if (!(await focused.isVisible()) || !(await focused.isEditable()))
        return fail("TARGET_NOT_FOUND", "Focus an editable element");
      const read = () =>
        focused.evaluate((el) =>
          el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement
            ? el.value
            : (el.textContent ?? ""),
        );
      const before = await read();
      const sensitive = (await focused.getAttribute("type"))?.toLowerCase() === "password";
      if (o.via === "runner") return fail("USAGE", "Use set or keys on the web");
      if (o.via === "keys") {
        if (o.replace) await focused.selectText();
        await p.keyboard.type(text);
      } else await focused.fill(o.replace ? text : before + text);
      const value = await read();
      const expected = o.replace ? text : before + text;
      if (
        o.via === "keys" && !o.replace
          ? !value.includes(text) || (value === before && !!text)
          : value !== expected
      )
        return fail("TYPE_MISMATCH", "Typed value did not match");
      return ok(sensitive ? {} : { value: createRedactor().text(value) });
    });
  }
  key(name: string): Answer<void> {
    return this.run(async (p) => {
      await p.keyboard.press(name);
      return ok(undefined);
    });
  }
  scroll(o: Parameters<Driver["scroll"]>[0]): Answer<void> {
    return this.run(async (p) => {
      if (o.into) {
        const bad = invalid(o.into);
        if (bad) return err(bad);
        if (o.into.by === "point") await p.mouse.move(o.into.at.x, o.into.at.y);
        else {
          const el = locate(p, o.into);
          await el.scrollIntoViewIfNeeded({ timeout: DEFAULT_TIMEOUT_MS.web });
          if (o.dy) await el.hover();
        }
      }
      if (o.dy) await p.mouse.wheel(0, o.dy);
      return ok(undefined);
    });
  }
  wait(...[condition, o]: Parameters<Driver["wait"]>): Answer<{ elapsedMs: number }> {
    return this.run(async (p) => {
      const start = this.clock.now();
      const r = await waitFor(p, condition, {
        ...o,
        clock: this.clock,
        recorder: this.session.recorder,
      });
      return r.ok ? ok({ elapsedMs: this.clock.now() - start }) : r;
    });
  }
  shot(name?: string): Answer<Artifact> {
    return this.run(async (p) => {
      for (;;) {
        const options = { name: name ?? "shot-" + ++this.counter, dir: this.scratch };
        const path = output(options, "png");
        if (!this.files.has(path.toLowerCase()) && !existsSync(path)) {
          this.files.add(path.toLowerCase());
          return ok(await shot(p, options));
        }
        if (name !== undefined) return fail("USAGE", "Choose another screenshot name");
      }
    });
  }
  tree(): Answer<A11yNode> {
    return this.run(async (p) => {
      const cdp = await p.context().newCDPSession(p);
      try {
        const { nodes } = await cdp.send("Accessibility.getFullAXTree");
        const map = new Map(nodes.map((n) => [n.nodeId, n]));
        const redactor = createRedactor();
        function build(id: string): A11yNode[] {
          const n = map.get(id);
          if (!n) return [];
          const children = n.childIds?.flatMap(build) ?? [];
          if (n.ignored) return children;
          return [
            {
              role: String(n.role?.value ?? "generic"),
              name: redactor.text(String(n.name?.value ?? "")),
              states: n.properties?.filter((s) => s.value.value === true).map((s) => s.name) ?? [],
              children,
            },
          ];
        }
        return ok(build(nodes[0]?.nodeId ?? "")[0] ?? { role: "document" });
      } finally {
        await cdp.detach();
      }
    });
  }
  measure(...[at, o]: Parameters<Driver["measure"]>): Answer<Measurement[]> {
    return this.run((p) =>
      measure(p, at, { ...o, clock: this.clock, recorder: this.session.recorder }),
    );
  }
  logs(o: Parameters<Driver["logs"]>[0] = {}): Answer<LogEntry[]> {
    return this.run(async () =>
      ok(
        this.session.recorder.logs.filter(
          (l) =>
            l.mark > (o.sinceMark ?? 0) &&
            LEVELS.indexOf(l.level) >= LEVELS.indexOf(o.level ?? "debug"),
        ),
      ),
    );
  }
  requests(o: Parameters<Driver["requests"]>[0] = {}): Answer<RequestEntry[]> {
    return this.run(async () => {
      await this.session.recorder.flush();
      return ok(this.session.recorder.requests.filter((r) => r.mark > (o.sinceMark ?? 0)));
    });
  }
  eval(js: string): Answer<unknown> {
    return this.run(async (p) => ok(await p.evaluate(js)));
  }
  trace(op: "start" | "stop"): Answer<Artifact | undefined> {
    return this.run<Artifact | undefined>(async () => {
      if (op === "start" && !this.tracing) {
        this.tracing = await startTrace(this.session.context, {
          dir: this.scratch,
          name: "trace-" + ++this.counter,
          clock: this.clock,
        });
        return ok(undefined);
      }
      if (op === "stop" && this.tracing) {
        const trace = this.tracing;
        this.tracing = undefined;
        return ok(await trace.stop());
      }
      return fail("USAGE", "Invalid trace transition");
    });
  }
  async state(): Promise<SessionState> {
    const { page, recorder } = this.session;
    const closed = this.closing !== undefined || page.isClosed();
    return {
      kind: this.kind,
      closed,
      ...(this.pid ? { pid: this.pid } : {}),
      ...(!closed
        ? {
            url: redactUrl(page.url()),
            title: createRedactor().text(await page.title().catch(() => "")),
          }
        : {}),
      tracing: !!this.tracing,
      marks: { logs: recorder.logs.length, requests: recorder.requests.length },
    };
  }
  async close(): Promise<TeardownReport> {
    // A concurrent caller must also wait for process exit and profile release.
    if (this.closing) {
      const report = await this.closing;
      return report.complete ? { items: [], complete: true } : report;
    }
    this.closing = this.teardown();
    return this.closing;
  }

  private async teardown(): Promise<TeardownReport> {
    await this.tracing?.stop().catch(() => {});
    this.tracing = undefined;
    const failed = await this.session.close().then(
      () => this.session.closeFailed === true,
      () => true,
    );
    return {
      items: [
        { what: "browser", outcome: failed ? "failed" : this.session.owned ? "stopped" : "kept" },
      ],
      complete: !failed,
    };
  }
}
