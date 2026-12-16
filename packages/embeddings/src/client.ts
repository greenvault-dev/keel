import { type Clock, type FetchLike, withTimeout } from "@keel-kit/base";
import { err, ok, type Result } from "@keel-kit/result";
import { ErrorBody } from "@keel-kit/result/http";
import {
  decodeVector,
  type Embedder,
  type EmbedFailure,
  EmbedResponseSchema,
  EmbedFailures as F,
  HealthSchema,
} from "./index.ts";

type Identity = { model: string; dim: number };
export interface EmbedClient extends Embedder {
  health(signal?: AbortSignal): Promise<Result<Identity, EmbedFailure>>;
}
const bad = () => err(F.make("bad_reply", "Malformed embedding response"));
export function createEmbedClient(o: {
  fetch: FetchLike;
  clock: Clock;
  url: string;
  expect: Identity;
  timeoutMs: number;
}): EmbedClient {
  const fetchRequest = o.fetch;
  async function request(
    texts?: readonly string[],
    signal?: AbortSignal,
  ): Promise<Result<Identity & { vectors: Float32Array[] }, EmbedFailure>> {
    const ac = new AbortController();
    if (signal?.aborted) return err(F.make("aborted", "Cancelled"));
    async function read(): Promise<Result<Identity & { vectors: Float32Array[] }, EmbedFailure>> {
      const res = await fetchRequest(o.url.replace(/\/$/, "") + (texts ? "/embed" : "/health"), {
        signal: ac.signal,
        ...(texts
          ? {
              method: "POST",
              headers: { "content-type": "application/json" },
              body: JSON.stringify({ texts, encoding: "base64" }),
            }
          : {}),
      });
      const body: unknown = await res.json().catch(() => null);
      if (!res.ok) {
        const code = ErrorBody.safeParse(body).data?.error;
        if (code === "too_many")
          return err(
            F.make("too_many", "Limit exceeded", {
              max: Number(res.headers.get("x-max-texts")) || 0,
            }),
          );
        if (code === "not_ready" || code === "busy" || code === "aborted")
          return err(F.make(code, code));
        return bad();
      }
      const v = texts
        ? EmbedResponseSchema.safeParse(body).data
        : HealthSchema.safeParse(body).data;
      if (!v) return bad();
      const { model, dim } = v;
      if (model !== o.expect.model || dim !== o.expect.dim)
        return err(F.make("mismatch", "Unexpected embedding model", { model, dim }));
      if ("ready" in v && !v.ready) return err(F.make("not_ready", "Warming up"));
      const vectors: Float32Array[] = [];
      if ("vectors" in v) {
        if (v.vectors.length !== texts?.length) return bad();
        for (const row of v.vectors) {
          const a = typeof row === "string" ? decodeVector(row, dim) : Float32Array.from(row);
          if (a?.length !== dim || !a.every(Number.isFinite)) return bad();
          vectors.push(a);
        }
      }
      return ok({ model, dim, vectors });
    }
    try {
      const r = await withTimeout(read(), o.timeoutMs, {
        clock: o.clock,
        ...(signal ? { signal } : {}),
      });
      if (!r.ok) {
        ac.abort();
        return err(F.make(r.error.kind, r.error.message));
      }
      return r.value;
    } catch {
      return err(F.make("unreachable", "Embedding service unavailable"));
    }
  }
  return {
    ...o.expect,
    embed: request,
    async health(signal) {
      const r = await request(undefined, signal);
      return r.ok ? ok({ model: r.value.model, dim: r.value.dim }) : r;
    },
  };
}
