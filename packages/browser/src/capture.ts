import { writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { type Clock, systemClock } from "@keel-kit/base";
import { type Artifact, artifactPath, type LogEntry, type RequestEntry } from "@keel-kit/drive";
import { assertInScratch } from "@keel-kit/drive/node";
import { createRedactor, REDACTED, redactHeaders, redactUrl } from "@keel-kit/log/redact";
import type {
  BrowserContext,
  ConsoleMessage,
  Page,
  Request,
  Response,
  WebError,
} from "playwright-core";

export interface ServerTiming {
  name: string;
  duration?: number;
  description?: string;
}
export function parseServerTiming(header: string): ServerTiming[] {
  const entries: ServerTiming[] = [];
  for (const item of header.split(/,(?=(?:[^"]*"[^"]*")*[^"]*$)/)) {
    const [name, ...fields] = item.trim().split(/;(?=(?:[^"]*"[^"]*")*[^"]*$)/);
    if (!name?.trim()) continue;
    const entry: ServerTiming = { name: name.trim() };
    for (const f of fields) {
      const [key, value] = f.trim().split(/=(.*)/);
      if (key?.toLowerCase() === "dur" && value && Number.isFinite(Number(value)))
        entry.duration = Number(value);
      if (key?.toLowerCase() === "desc" && value) entry.description = value.replace(/^"|"$/g, "");
    }
    entries.push(entry);
  }
  return entries;
}
/** Earliest epoch time at which the final quiet interval is complete. */
export function networkSettledMs(
  entries: readonly RequestEntry[],
  quietMs: number,
): number | undefined {
  let last = 0;
  for (const e of entries) {
    if (e.endedAt === undefined) return undefined;
    last = Math.max(last, e.endedAt);
  }
  return entries.length ? last + quietMs : undefined;
}
export interface Recorder {
  readonly logs: readonly LogEntry[];
  readonly requests: readonly RequestEntry[];
  readonly timings: ReadonlyMap<number, ServerTiming[]>;
  readonly startedAt: number;
  flush(): Promise<void>;
  stop(): void;
}
export function record(
  target: Page | BrowserContext,
  o: { ignore?: readonly RegExp[]; clock?: Clock } = {},
): Recorder {
  const logs: LogEntry[] = [],
    requests: RequestEntry[] = [];
  const timings = new Map<number, ServerTiming[]>();
  const clock = o.clock ?? systemClock;
  const redactor = createRedactor();
  const indices = new WeakMap<Request, number>();
  const pending = new Set<Promise<void>>();
  const log = (source: string, text: string, level: LogEntry["level"]) => {
    const safe = redactor.text(
      text
        .replace(/https?:\/\/[^\s]+/gi, redactUrl)
        .replace(/\b(?:authorization|cookie|set-cookie)\s*[:=].*/gi, REDACTED),
    );
    logs.push({ mark: logs.length + 1, source, text: safe, level, at: clock.now() });
  };
  const consoleLine = (m: ConsoleMessage) =>
    log(
      "console",
      m.text(),
      m.type() === "warning"
        ? "warn"
        : m.type() === "error"
          ? "error"
          : m.type() === "debug"
            ? "debug"
            : "info",
    );
  const error = (e: Error) => log("pageerror", e.message, "error");
  const webError = (e: WebError) => error(e.error());
  const start = (r: Request) => {
    if (o.ignore?.some((re) => new RegExp(re).test(r.url()))) return;
    indices.set(r, requests.length);
    requests.push({
      mark: requests.length + 1,
      method: r.method(),
      url: /^(data|blob):/.test(r.url()) ? REDACTED : redactUrl(r.url()),
      startedAt: clock.now(),
      resourceType: r.resourceType(),
    });
  };
  const update = (r: Request, fields: Partial<RequestEntry>) => {
    const i = indices.get(r);
    if (i !== undefined && requests[i]) requests[i] = { ...requests[i], ...fields };
  };
  const response = (res: Response) => {
    const req = res.request();
    update(req, { status: res.status() });
    const i = indices.get(req);
    const value = res.headers()["server-timing"];
    if (i !== undefined && value) timings.set(i + 1, parseServerTiming(value));
  };
  const finished = (r: Request) => {
    update(r, { endedAt: clock.now() });
    if (!indices.has(r)) return;
    const task = r
      .sizes()
      .then((s) => update(r, { bytes: s.responseBodySize }))
      .catch(() => {});
    pending.add(task);
    void task.finally(() => pending.delete(task));
  };
  const failed = (r: Request) =>
    update(r, { endedAt: clock.now(), failure: redactor.text(r.failure()?.errorText ?? "failed") });
  if ("pages" in target) target.on("weberror", webError);
  else target.on("pageerror", error);
  target.on("console", consoleLine);
  target.on("request", start);
  target.on("response", response);
  target.on("requestfinished", finished);
  target.on("requestfailed", failed);
  return {
    logs,
    requests,
    timings,
    startedAt: clock.now(),
    async flush() {
      await Promise.all(pending);
    },
    stop() {
      if ("pages" in target) target.off("weberror", webError);
      else target.off("pageerror", error);
      target.off("console", consoleLine);
      target.off("request", start);
      target.off("response", response);
      target.off("requestfinished", finished);
      target.off("requestfailed", failed);
    },
  };
}
interface Output {
  dir: string;
  name: string;
}
export function output(o: Output, ext: string): string {
  const dir = resolve(o.dir);
  const file = artifactPath(dir, o.name, ext);
  if (!file.ok) throw file.error;
  const safe = assertInScratch(file.value, dir);
  if (!safe.ok) throw safe.error;
  return safe.value;
}
async function save(
  path: string,
  kind: Artifact["kind"],
  mime: string,
  data: Uint8Array,
): Promise<Artifact> {
  await writeFile(path, data, { mode: 0o600, flag: "wx" });
  return { kind, path, mime, bytes: data.byteLength };
}
export async function shot(page: Page, o: Output & { fullPage?: boolean }): Promise<Artifact> {
  return save(
    output(o, "png"),
    "screenshot",
    "image/png",
    await page.screenshot({ fullPage: o.fullPage ?? false }),
  );
}
export interface Trace {
  stop(): Promise<Artifact>;
}
export async function startTrace(
  ctx: BrowserContext,
  o: Output & { clock?: Clock },
): Promise<Trace> {
  const path = output(o, "json");
  const recorder = record(ctx, o);
  const headers: Record<string, string>[] = [];
  function capture(message: Request | Response) {
    // Store only timing-independent metadata. No bodies, cookies or referrers.
    const h = redactHeaders(message.headers());
    headers.push(
      Object.fromEntries(
        Object.entries(h).filter(([key]) => ["content-length", "content-type"].includes(key)),
      ),
    );
  }
  ctx.on("request", capture);
  ctx.on("response", capture);
  let result: Promise<Artifact> | undefined;
  async function finish() {
    ctx.off("request", capture);
    ctx.off("response", capture);
    recorder.stop();
    await recorder.flush();
    return save(
      path,
      "trace",
      "application/json",
      Buffer.from(
        JSON.stringify({ version: 1, requests: recorder.requests, logs: recorder.logs, headers }),
      ),
    );
  }
  return {
    stop() {
      result ??= finish();
      return result;
    },
  };
}
