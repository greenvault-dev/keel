import {
  type BackoffPolicy,
  backoffDelay,
  type Cancel,
  type Clock,
  checkBackoffPolicy,
  createKeyedLane,
  retry,
  systemRandom,
} from "@keel-kit/base";
import { type CopyNamespace, defineCopy } from "@keel-kit/copy";
import { type KeyValueStorage, prefixed, storedItem } from "@keel-kit/device";
import { err, ok } from "@keel-kit/result";
import { z } from "zod";
import {
  type Breadcrumb,
  type ClientReport,
  type Device,
  type ErrorSource,
  errorCode,
  type HealthSpec,
  LIMITS,
  type PlatformBreadcrumb,
  reduceStack,
  reportSchema,
  sanitize,
  signature,
} from "./schema.ts";

export * from "./schema.ts";

const messages = {
  title: "Diagnostics",
  report: "Report a problem",
  note: "Optional note • Only include details you want to share",
  sent: "Report sent",
  queued: "Queued for retry",
  skipped: "Report not sent",
  recent: "Recent reports",
  sending: "Sending",
} as const;
export const healthCopy: CopyNamespace<"health", typeof messages> = defineCopy({
  id: "health",
  baseLocale: "en",
  messages,
  translations: {
    de: {
      title: "Diagnose",
      report: "Problem melden",
      note: "Optionale Notiz • Nur Angaben eintragen, die du teilen möchtest",
      sent: "Bericht gesendet",
      queued: "Für erneuten Versuch gespeichert",
      skipped: "Bericht nicht gesendet",
      recent: "Letzte Berichte",
      sending: "Wird gesendet",
    },
  },
});
export interface HealthEnv {
  storage: KeyValueStorage | null;
  send(r: ClientReport): Promise<number>;
  clock: Clock;
  build(): string | null;
  device(): Device;
  backoff: BackoffPolicy;
}
export type Delivery = "sent" | "queued" | "skipped";
export interface RecentReport {
  at: number;
  kind: ClientReport["kind"];
  code: string;
  status: Delivery;
}
export interface ClientHealth<B extends string> {
  breadcrumb(name: B | PlatformBreadcrumb, data?: Record<string, unknown>): void;
  report(i: {
    kind: "user" | "invariant";
    code: string;
    detail?: Record<string, unknown>;
    note?: string;
  }): Promise<Delivery>;
  captureError(source: ErrorSource, error: unknown): void;
  rootErrorOptions(): { onUncaughtError(e: unknown): void; onCaughtError(e: unknown): void };
  runInvariants(): Promise<readonly { code: string; result: "healthy" | "repaired" | "broken" }[]>;
  recent(): readonly RecentReport[];
  flush(o?: { force?: boolean }): Promise<void>;
  dispose(): void;
  readonly clock: Clock;
  readonly storage: KeyValueStorage | null;
  liveness(kind: "stall" | "unclean_exit", code: "beat" | "render" | "stale"): void;
}
function retryable(status: number) {
  return (
    status === 0 ||
    status === 401 ||
    status === 429 ||
    (status >= 500 && status < 600 && status !== 503)
  );
}
export function createClientHealth<B extends string>(
  spec: HealthSpec<B>,
  env: HealthEnv,
): ClientHealth<B> {
  const { clock, backoff } = env;
  checkBackoffPolicy(backoff);
  const schema = reportSchema(spec),
    storage = env.storage && prefixed(env.storage, "health");
  const crumbs: Breadcrumb<B | PlatformBreadcrumb>[] = [];
  // Persist one entry per signature so unrelated tabs never replace one another's queues.
  const pending = storage && prefixed(storage, "pending");
  const itemSchema = z.strictObject({
    r: schema,
    due: z.number(),
    attempt: z.number().int().nonnegative(),
  });
  const queue: z.infer<typeof itemSchema>[] = [];
  if (pending) {
    for (const key of pending.keys()) {
      const item = storedItem(pending, key, itemSchema).load();
      if (item && signature(item.r) === key) queue.push(item);
      else pending.remove(key);
    }
  }
  function trim() {
    while (queue.length > 20) {
      const first = queue.reduce((a, b) => (a.r.at <= b.r.at ? a : b));
      queue.splice(queue.indexOf(first), 1);
      pending?.remove(signature(first.r));
    }
  }
  trim();
  function persist(item: z.infer<typeof itemSchema>) {
    if (pending) storedItem(pending, signature(item.r), itemSchema).save(item);
  }
  const recent: RecentReport[] = [];
  const sent = new Map<string, number>();
  let cancel: Cancel | undefined,
    disposed = false,
    retryController = new AbortController();
  const lane = createKeyedLane();
  function schedule() {
    cancel?.();
    if (queue.length && !disposed)
      cancel = clock.setTimeout(
        () => {
          void flush();
        },
        Math.max(0, Math.min(...queue.map((q) => q.due)) - clock.now()),
      );
  }
  function last(key: string) {
    return Math.max(sent.get(key) ?? -Infinity, Number(storage?.get("sent." + key) ?? -Infinity));
  }
  async function drain(force: boolean) {
    for (const item of queue.slice()) {
      if (disposed || (!force && item.due > clock.now()) || !queue.includes(item)) continue;
      const key = signature(item.r);
      const result = await retry(
        async () => {
          if (!queue.includes(item) || clock.now() - last(key) < 3600000) return ok(false);
          let status = 0;
          try {
            status = await env.send(item.r);
          } catch {
            /* Network unavailable. */
          }
          if (status >= 200 && status < 300) return ok(true);
          return err({ kind: "delivery", message: "Delivery failed", status });
        },
        {
          clock,
          signal: retryController.signal,
          random: systemRandom,
          policy: { ...backoff, maxAttempts: backoff.maxAttempts ?? 1 },
          shouldRetry: (e) => retryable(e.status),
        },
      );
      if (disposed && !result.ok) return;
      const index = queue.indexOf(item);
      if (result.ok && result.value) {
        sent.set(key, clock.now());
        storage?.set("sent." + key, String(clock.now()));
      }
      if (index < 0) continue;
      if (!result.ok && result.error.kind === "delivery" && retryable(result.error.status)) {
        item.due =
          clock.now() +
          (backoffDelay(
            { ...backoff, maxAttempts: Number.MAX_SAFE_INTEGER },
            ++item.attempt,
            systemRandom,
          ) ?? backoff.maxMs);
        persist(item);
      } else {
        pending?.remove(key);
        queue.splice(index, 1);
        const entry = recent.find((x) => x.at === item.r.at && x.code === item.r.code);
        if (entry) entry.status = result.ok && result.value ? "sent" : "skipped";
      }
    }
  }
  async function flush(o?: { force?: boolean }) {
    await lane.run("queue", async () => {
      if (disposed) return;
      try {
        await drain(!!o?.force);
      } finally {
        schedule();
      }
    });
  }
  async function enqueue(
    data: Pick<ClientReport, "kind" | "code" | "note" | "frames" | "source">,
    detail?: Record<string, unknown>,
  ): Promise<Delivery> {
    if (disposed) return "skipped";
    const at = clock.now();
    const parsed = schema.safeParse({
      ...data,
      at,
      detail: sanitize(detail),
      breadcrumbs: crumbs,
      device: env.device(),
      build: env.build(),
    });
    if (!parsed.success) return "skipped";
    const r = parsed.data,
      key = signature(r);
    if (at - last(key) < 3600000 || queue.some((q) => signature(q.r) === key)) return "skipped";
    const entry: RecentReport = { kind: r.kind, at, code: r.code, status: "queued" };
    recent.unshift(entry);
    recent.splice(20);
    const item = { r, due: at, attempt: 0 };
    queue.push(item);
    persist(item);
    trim();
    await flush();
    return entry.status;
  }
  function breadcrumb(name: B | PlatformBreadcrumb, data?: Record<string, unknown>) {
    if (!spec.breadcrumbs.some((n) => n === name)) return;
    crumbs.push({ at: clock.now(), name, data: sanitize(data) });
    if (crumbs.length > LIMITS.breadcrumbs) crumbs.shift();
  }
  function captureError(source: ErrorSource, error: unknown) {
    breadcrumb("error", { source });
    const e = error instanceof Error ? error : new Error();
    void enqueue({
      kind: "error",
      source,
      code: errorCode(spec, e),
      frames: error instanceof Error ? reduceStack(e.stack) : [],
    });
  }
  schedule();
  return {
    clock,
    storage,
    breadcrumb,
    captureError,
    flush,
    dispose() {
      disposed = true;
      retryController.abort();
      cancel?.();
    },
    recent: () => recent.map((x) => ({ ...x })),
    report({ detail, ...r }) {
      return enqueue(r, detail);
    },
    liveness(kind, code) {
      void enqueue({ kind, code });
    },
    rootErrorOptions: () => ({
      onUncaughtError: (e) => captureError("render-uncaught", e),
      onCaughtError: (e) => captureError("render-caught", e),
    }),
    async runInvariants() {
      const results: { code: string; result: "healthy" | "repaired" | "broken" }[] = [];
      for (const i of spec.invariants) {
        let result: "healthy" | "repaired" | "broken" = "broken";
        try {
          if (await i.check()) result = "healthy";
          else if (i.repair) {
            await i.repair();
            if (await i.check()) result = "repaired";
          }
        } catch {
          /* A failing check is broken. */
        }
        results.push({ code: i.code, result });
        if (result !== "healthy") await enqueue({ kind: "invariant", code: i.code }, { result });
      }
      return results;
    },
  };
}
