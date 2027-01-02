import { type Clock, createLimiter, systemClock, withTimeout } from "@keel-kit/base";
import { ResourcePool } from "@keel-kit/base/pool";
import type { Logger } from "@keel-kit/log";
import { ok, type Result } from "@keel-kit/result";
import type { Browser, BrowserContext } from "playwright-core";
import { z } from "zod";
import { type BrowserFailure, failure } from "./failures.ts";
import { type LaunchOptions, type SharedBrowser, sharedBrowser } from "./launch.ts";

type Length = number | string;
export interface PdfRequest {
  html: string;
  css?: string;
  paper:
    | "css"
    | {
        format: "A4" | "Letter";
        margin: { top?: Length; bottom?: Length; left?: Length; right?: Length };
      };
  footer?: { text: string; fromPage?: number };
  locale: string;
  timeZone: string;
  timeoutMs: number;
  maxBytes: number;
}
const length = z.union([z.number().nonnegative(), z.string()]).exactOptional();
export const pdfRequestSchema: z.ZodType<PdfRequest> = z.object({
  html: z.string(),
  css: z.string().exactOptional(),
  paper: z.union([
    z.literal("css"),
    z.object({
      format: z.enum(["A4", "Letter"]),
      margin: z.object({ top: length, bottom: length, left: length, right: length }),
    }),
  ]),
  footer: z
    .object({ text: z.string(), fromPage: z.int().positive().exactOptional() })
    .exactOptional(),
  locale: z.string(),
  timeZone: z.string(),
  timeoutMs: z.number().nonnegative(),
  maxBytes: z.int().nonnegative(),
});
export interface PdfOutput {
  pdf: Uint8Array;
  pages?: number;
  blockedRequests: number;
  ms: number;
}
export interface PdfRenderer {
  pdf(r: PdfRequest, signal?: AbortSignal): Promise<Result<PdfOutput, BrowserFailure>>;
  close(): Promise<void>;
}
export type PdfOptions = (
  | { launch: LaunchOptions; shared?: never }
  | { shared: SharedBrowser; launch?: never }
) & {
  /** Trusted host layout pass for static markup, never taken from the print request.
   * Runs in the offline page after loading content. Must be self-contained. */
  prepareLayout?: () => void;
  maxConcurrent: number;
  maxQueued: number;
  closeTimeoutMs: number;
  logger?: Logger;
  clock?: Clock;
};
export function countPdfPages(pdf: Uint8Array): number | undefined {
  const text = Buffer.from(pdf).toString("latin1");
  return text.match(/\/Type\s*\/Page\b/g)?.length;
}
export function inlineCss(html: string, css: string): string {
  const style = "<style>" + css.replace(/<\/style/gi, "<\\/style") + "</style>";
  return /<\/head\s*>/i.test(html)
    ? html.replace(/<\/head\s*>/i, () => style + "</head>")
    : html + style;
}
function styles(r: PdfRequest) {
  const css = r.css ?? "";
  if (!r.footer) return css;
  const label = JSON.stringify(r.footer.text).replaceAll("<", "\\3c ");
  const range = (r.footer.fromPage ?? 1) + " infinite";
  // Page margin boxes have no nth-page selector. A ranged style suppresses both parts until fromPage.
  return (
    css +
    `
@counter-style keel-blank { system: cyclic; symbols: "\\200b"; }
@counter-style keel-label { system: cyclic; symbols: ${label}; range: ${range}; fallback: keel-blank; }
@counter-style keel-number { system: extends decimal; range: ${range}; fallback: keel-blank; }
@page { @bottom-center { content: counter(page, keel-label) " " counter(page, keel-number); } }`
  );
}

export async function launchPdfRenderer(o: PdfOptions): Promise<PdfRenderer> {
  const clock = o.clock ?? o.launch?.clock ?? systemClock;
  const limiter = createLimiter({ concurrency: o.maxConcurrent, maxQueue: o.maxQueued });
  const shutdown = new AbortController();
  const shared =
    o.shared ??
    sharedBrowser({
      ...o.launch,
      pool: new ResourcePool<Browser>({ clock, idleMs: Number.MAX_SAFE_INTEGER }),
    });
  const retired = new WeakSet<Browser>();
  async function retire(browser: Browser) {
    if (retired.has(browser)) return;
    retired.add(browser);
    o.logger?.warn("browser.pdf_retired");
    await withTimeout(
      (shared.retire?.(browser) ?? browser.close()).catch(() => {}),
      o.closeTimeoutMs,
      { clock },
    );
  }
  async function release(context: BrowserContext, browser: Browser) {
    const closed = await withTimeout(
      context.close().then(
        () => true,
        () => false,
      ),
      o.closeTimeoutMs,
      { clock },
    );
    if (!closed.ok || !closed.value) await retire(browser);
  }
  async function print(
    r: PdfRequest,
    signal: AbortSignal,
    start: number,
  ): Promise<Result<PdfOutput, BrowserFailure>> {
    let cleanup: (() => Promise<void>) | undefined;
    let expired = false;
    async function render(retry = true): Promise<Result<PdfOutput, BrowserFailure>> {
      const b = await shared.get();
      if (!b.ok || expired || retired.has(b.value)) return failure("render_failed");
      const browser = b.value;
      let ctx: BrowserContext;
      try {
        ctx = await browser.newContext({
          javaScriptEnabled: false,
          serviceWorkers: "block",
          offline: true,
          acceptDownloads: false,
          locale: r.locale,
          timezoneId: r.timeZone,
        });
      } catch (e) {
        if (!browser.isConnected() && retry && !expired) return render(false);
        throw e;
      }
      if (expired) {
        await release(ctx, browser);
        return failure("aborted");
      }
      cleanup = () => release(ctx, browser);
      let blockedRequests = 0;
      const intercepted = new Set<string>();
      await ctx.route("**/*", async (route) => {
        blockedRequests++;
        intercepted.add(route.request().url());
        await route.abort("blockedbyclient");
      });
      const page = await ctx.newPage();
      await page.setContent(inlineCss(r.html, styles(r)), { waitUntil: "load", timeout: 0 });
      // Chromium suppresses scripts and local file loads before they can reach routing.
      const prevented = await page.evaluate(() =>
        Array.from(
          document.querySelectorAll(
            "script[src],img[src],iframe[src],embed[src],link[rel=stylesheet][href],object[data]",
          ),
          (e) => {
            const raw =
              e.getAttribute("src") ?? e.getAttribute("href") ?? e.getAttribute("data") ?? "";
            return URL.parse(raw, document.baseURI)?.href ?? raw;
          },
        ),
      );
      for (const url of prevented)
        if (url && !/^(data:|about:)/i.test(url) && !intercepted.has(url)) blockedRequests++;
      if (o.prepareLayout) {
        await page.emulateMedia({ media: "print" });
        await page.evaluate(o.prepareLayout);
      }
      const pdf = await page.pdf({
        printBackground: true,
        preferCSSPageSize: r.paper === "css",
        ...(r.paper === "css" ? {} : r.paper),
      });
      if (pdf.byteLength > r.maxBytes) return failure("too_large");
      const pages = countPdfPages(pdf);
      return ok({ pdf, blockedRequests, ms: clock.now() - start, ...(pages ? { pages } : {}) });
    }
    try {
      const remaining = r.timeoutMs - (clock.now() - start);
      if (remaining <= 0) return failure("pdf_timeout");
      const result = await withTimeout(render(), remaining, { clock, signal });
      return result.ok
        ? result.value
        : failure(result.error.kind === "timeout" ? "pdf_timeout" : "aborted");
    } catch {
      return failure("render_failed");
    } finally {
      expired = true;
      await cleanup?.();
    }
  }
  return {
    async pdf(r, signal) {
      if (shutdown.signal.aborted) return failure("closed");
      if (!pdfRequestSchema.safeParse(r).success) return failure("render_failed");
      const start = clock.now();
      const deadline = new AbortController();
      const cancel = clock.setTimeout(() => deadline.abort(), r.timeoutMs);
      const combined = AbortSignal.any([
        shutdown.signal,
        deadline.signal,
        ...(signal ? [signal] : []),
      ]);
      try {
        const run = await limiter.run((s) => print(r, s, start), combined);
        if (shutdown.signal.aborted) return failure("closed");
        if (signal?.aborted) return failure("aborted");
        if (deadline.signal.aborted) return failure("pdf_timeout");
        return run.ok ? run.value : failure(run.error.kind);
      } finally {
        cancel();
      }
    },
    async close() {
      shutdown.abort();
      if (!o.shared) await withTimeout(shared.close(), o.closeTimeoutMs, { clock });
    },
  };
}
