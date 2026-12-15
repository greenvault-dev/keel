import { type Clock, systemClock, withTimeout } from "@keel-kit/base";
import {
  type Condition,
  checkPoint,
  checkTimeout,
  DEFAULT_TIMEOUT_MS,
  type DriveFailure,
  type Locator,
  type Measurement,
  type Probe,
  pollUntil,
  urlMatches,
} from "@keel-kit/drive";
import { createRedactor, redactUrl } from "@keel-kit/log/redact";
import { err, ok, type Result } from "@keel-kit/result";
import type { Locator as ElementLocator, Page } from "playwright-core";
import { networkSettledMs, type Recorder, record } from "./capture.ts";
import type { PageSnapshot } from "./detect.ts";
import { fail } from "./errors.ts";

// Playwright validates the ARIA role vocabulary. Reject selector syntax before dispatch.
function isRole(role: string): role is Parameters<Page["getByRole"]>[0] {
  return /^[a-z]+$/.test(role);
}
export function locate(page: Page, at: Exclude<Locator, { by: "point" }>): ElementLocator {
  switch (at.by) {
    case "css":
      return page.locator(at.selector);
    case "id":
      return page.locator("[id=" + JSON.stringify(at.id) + "]");
    case "role":
      if (!isRole(at.role)) throw new Error("Invalid role");
      return page.getByRole(at.role, at.name === undefined ? {} : { name: at.name });
    case "label":
      return page.getByLabel(at.label);
    case "text":
      return page.getByText(at.text, { exact: at.exact ?? false });
    default:
      throw new Error("Unknown locator");
  }
}
export function invalid(at: Locator): DriveFailure | undefined {
  return at.by === "point" ? checkPoint("web", at.at) : undefined;
}

export async function snapshot(page: Page): Promise<PageSnapshot | undefined> {
  try {
    const value = await page.evaluate(() => {
      if (document.readyState === "loading" || !document.body) return undefined;
      return {
        url: location.href,
        text: document.body.innerText,
        structure: Array.from(
          document.body.querySelectorAll("*"),
          (e) =>
            e.localName +
            (e.id ? "#" + e.id : "") +
            (e.hasAttribute("role") ? "[role=" + e.getAttribute("role") + "]" : ""),
        ),
      };
    });
    if (value)
      return { ...value, url: redactUrl(value.url), text: createRedactor().text(value.text) };
  } catch {
    /* document was replaced */
  }
  return undefined;
}

async function probe(
  page: Page,
  c: Condition,
  clock: Clock,
  recorder?: Recorder,
): Promise<Result<Probe, DriveFailure>> {
  switch (c.kind) {
    case "hidden":
    case "visible": {
      const bad = invalid(c.at);
      if (bad) return err(bad);
      const visible =
        c.at.by === "point"
          ? await page.evaluate((p) => !!document.elementFromPoint(p.x, p.y), c.at.at)
          : await locate(page, c.at).first().isVisible();
      return ok({ met: visible === (c.kind === "visible"), last: visible ? "visible" : "hidden" });
    }
    case "text": {
      const met = await page.getByText(c.text).first().isVisible();
      return ok({ met, last: met ? "visible" : "not found" });
    }
    case "url":
      return ok({ met: urlMatches(page.url(), c.pattern), last: redactUrl(page.url()) });
    case "js": {
      const value: unknown = await page.evaluate(c.expr);
      return ok({ met: !!value, last: String(Boolean(value)) });
    }
    case "quiet": {
      if (!recorder) return fail("USAGE", "Network quiet requires a recorder");
      const settled = recorder.requests.length
        ? networkSettledMs(recorder.requests, c.quietMs)
        : recorder.startedAt + c.quietMs;
      return ok({
        met: settled !== undefined && clock.now() >= settled,
        last: settled === undefined ? "in flight" : "idle",
      });
    }
    default:
      return fail("USAGE", "Unknown web condition", "Use visible, hidden, text, url, js or quiet");
  }
}
interface WaitOptions {
  timeoutMs?: number;
  recorder?: Recorder;
  clock?: Clock;
}
export async function waitFor(
  page: Page,
  c: Condition,
  o: WaitOptions = {},
): Promise<Result<void, DriveFailure>> {
  const timeoutMs = o.timeoutMs ?? DEFAULT_TIMEOUT_MS.web;
  const clock = o.clock ?? systemClock;
  const bad = checkTimeout(timeoutMs);
  if (bad) return err(bad);
  const own = c.kind === "quiet" && !o.recorder ? record(page, { clock }) : undefined;
  const rec = o.recorder ?? own;
  const deadline = clock.now() + timeoutMs;
  try {
    const r = await pollUntil(
      async () => {
        try {
          const p = probe(page, c, clock, rec);
          const seen =
            c.kind === "js"
              ? await withTimeout(p, Math.max(1, deadline - clock.now()), { clock })
              : ok(await p);
          if (!seen.ok) return { met: false, last: "pending" };
          return seen.value.ok ? seen.value.value : seen.value.error;
        } catch {
          return { met: false, last: "page unavailable" };
        }
      },
      {
        clock,
        timeoutMs,
        condition: c,
        context: async () => ({
          url: page.url(),
          title: await page.title().catch(() => ""),
          recent: (rec?.logs ?? [])
            .filter((l) => l.level === "error")
            .slice(-10)
            .map((l) => l.text),
        }),
      },
    );
    return r.ok ? ok(undefined) : r;
  } finally {
    own?.stop();
  }
}

function inspect(el: Node | null, probes: readonly string[]) {
  if (!(el instanceof Element)) return undefined;
  const { x, y, width, height } = el.getBoundingClientRect();
  const css = getComputedStyle(el);
  const metrics: Record<string, number> = {
    scrollWidth: el.scrollWidth,
    scrollHeight: el.scrollHeight,
  };
  for (const key of probes) {
    const n = Number.parseFloat(css.getPropertyValue(key));
    if (Number.isFinite(n)) metrics[key] = n;
  }
  return {
    visible: !!(width && height) && css.visibility === "visible",
    rect: { unit: "css" as const, x, y, width, height },
    text: el.textContent ?? "",
    metrics,
  };
}
export async function measure(
  page: Page,
  at: readonly Locator[],
  o: {
    expect?: readonly Condition[];
    probes?: readonly string[];
    clock?: Clock;
    recorder?: Recorder;
  } = {},
): Promise<Result<Measurement[], DriveFailure>> {
  const out: Measurement[] = [];
  try {
    for (const loc of at) {
      const bad = invalid(loc);
      if (bad) return err(bad);
      const el: import("playwright-core").JSHandle<Node | null> | undefined =
        loc.by === "point"
          ? await page.evaluateHandle((p) => document.elementFromPoint(p.x, p.y), loc.at)
          : await locate(page, loc)
              .first()
              .elementHandles()
              .then((a) => a[0]);
      try {
        const row = await el?.evaluate(inspect, o.probes ?? []);
        out.push({
          of: "locator",
          at: loc,
          found: !!row,
          ...(row ? { ...row, text: createRedactor().text(row.text) } : {}),
        });
      } finally {
        await el?.dispose();
      }
    }
    for (const condition of o.expect ?? []) {
      const r = await probe(page, condition, o.clock ?? systemClock, o.recorder);
      if (!r.ok) return r;
      out.push({ of: "expect", condition, ...r.value });
    }
    return ok(out);
  } catch {
    return fail("TARGET_NOT_FOUND", "Cannot measure the requested element");
  }
}
