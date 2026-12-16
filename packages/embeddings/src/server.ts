import { createLimiter, encodeBase64url } from "@keel-kit/base";
import type { Logger } from "@keel-kit/log";
import { invariant } from "@keel-kit/result";
import { type ErrorBody, toErrorBody } from "@keel-kit/result/http";
import {
  type Embedder,
  type EmbedFailure,
  EmbedRequestSchema,
  encodeVector,
  EmbedFailures as F,
} from "./index.ts";

async function body(req: Request, max: number) {
  const reader = req.body?.getReader(),
    decoder = new TextDecoder();
  if (!reader) return null;
  let n = 0,
    s = "";
  for (;;) {
    const r = await reader.read();
    if (r.done) return EmbedRequestSchema.safeParse(JSON.parse(s + decoder.decode())).data ?? null;
    n += r.value.length;
    if (n > max) {
      void reader.cancel().catch(() => {});
      return undefined;
    }
    s += decoder.decode(r.value, { stream: true });
  }
}
export function createEmbedHandler(o: {
  embedder: Embedder;
  cacheEntries: number;
  maxTexts: number;
  maxTextChars: number;
  maxBodyBytes: number;
  maxQueue: number;
  logger?: Logger;
}): { fetch(req: Request): Promise<Response>; markReady(): void } {
  const { model, dim } = o.embedder,
    gate = createLimiter({ concurrency: 1, maxQueue: o.maxQueue }),
    cache = new Map<string, Float32Array>();
  invariant(o.cacheEntries >= 0, "negative cache capacity");
  let ready = false,
    hits = 0,
    misses = 0;
  const error = (status: number, e: ErrorBody) =>
    Response.json(e, { status, headers: { "x-max-texts": String(o.maxTexts) } });
  const fail = (e: EmbedFailure) =>
    error(e.kind === "busy" ? 429 : e.kind === "too_many" ? 413 : 503, toErrorBody(e));
  return {
    markReady() {
      ready = true;
    },
    async fetch(req) {
      const path = new URL(req.url).pathname;
      if (path === "/health" && req.method === "GET")
        return Response.json({ ready, model, dim, cache: { size: cache.size, hits, misses } });
      if (path !== "/embed" || req.method !== "POST") return error(404, { error: "not_found" });
      if (!ready) return fail(F.make("not_ready", "Warming up"));
      const input = await body(req, o.maxBodyBytes).catch(() => null);
      if (input === null) return error(400, { error: "invalid" });
      if (
        !input ||
        input.texts.length > o.maxTexts ||
        input.texts.some((s) => s.length > o.maxTextChars)
      )
        return fail(F.make("too_many", "Request too large", { max: o.maxTexts }));
      const result = await gate.run(async (signal) => {
        const found = new Map<string, Float32Array>(),
          missing = new Map<string, string>();
        const keys = await Promise.all(
          input.texts.map(async (s) =>
            encodeBase64url(
              new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s))),
            ),
          ),
        );
        keys.forEach((k, i) => {
          const v = cache.get(k);
          if (v) {
            hits++;
            cache.delete(k);
            cache.set(k, v);
            found.set(k, v);
          } else if (!missing.has(k)) {
            misses++;
            missing.set(k, input.texts[i] ?? "");
          }
        });
        if (missing.size) {
          const r = await o.embedder.embed([...missing.values()], signal);
          if (!r.ok) return fail(r.error);
          if (
            r.value.model !== model ||
            r.value.vectors.length !== missing.size ||
            r.value.vectors.some((v) => v.length !== dim || !v.every(Number.isFinite))
          )
            return fail(F.make("bad_reply", "Invalid inference"));
          const ids = [...missing.keys()];
          r.value.vectors.forEach((v, i) => {
            const key = ids[i] ?? "";
            found.set(key, v);
            cache.set(key, v);
            if (cache.size > o.cacheEntries) cache.delete(cache.keys().next().value ?? "");
          });
        }
        return Response.json({
          model,
          dim,
          vectors: keys.map((k) => {
            const v = found.get(k);
            invariant(v, "missing vector");
            return input.encoding === "base64" ? encodeVector(v) : Array.from(v);
          }),
        });
      }, req.signal);
      return result.ok ? result.value : fail(F.make(result.error.kind, result.error.message));
    },
  };
}
