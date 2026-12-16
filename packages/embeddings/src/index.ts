export interface ModelSpec {
  id: string;
  revision: string;
  dim: number;
  maxTokens: number;
  pooling: "mean" | "cls";
  normalize: boolean;
  files: { model: { name: string; sha256: string }; tokenizer: { name: string; sha256: string } };
}
export type EmbedFailure = FailureOf<typeof EmbedFailures>;
export interface Embedder {
  readonly model: string;
  readonly dim: number;
  embed(
    texts: readonly string[],
    signal?: AbortSignal,
  ): Promise<Result<{ model: string; vectors: Float32Array[] }, EmbedFailure>>;
}

import { decodeBase64url, encodeBase64url } from "@keel-kit/base";
import {
  defineFailures,
  type FailureOf,
  type Failures,
  invariant,
  type Result,
} from "@keel-kit/result";
import { z } from "zod";

const empty = z.object({}),
  identity = { model: z.string().min(1), dim: z.int().positive() };
export const EmbedFailures: Failures<{
  unreachable: {};
  timeout: {};
  not_ready: {};
  bad_reply: {};
  mismatch: { model: string; dim: number };
  too_many: { max: number };
  busy: {};
  aborted: {};
}> = defineFailures({
  unreachable: empty,
  timeout: empty,
  not_ready: empty,
  bad_reply: empty,
  mismatch: z.object(identity),
  too_many: z.object({ max: z.int() }),
  busy: empty,
  aborted: empty,
});
export const EmbedRequestSchema: z.ZodType<{ texts: string[]; encoding: "json" | "base64" }> =
  z.object({ texts: z.array(z.string()), encoding: z.enum(["json", "base64"]).default("json") });
export const EmbedResponseSchema: z.ZodType<{
  model: string;
  dim: number;
  vectors: string[] | number[][];
}> = z.object({
  ...identity,
  vectors: z.union([z.array(z.string()), z.array(z.array(z.number()))]),
});
const count = z.int().nonnegative();
export const HealthSchema: z.ZodType<{
  ready: boolean;
  model: string;
  dim: number;
  cache: { size: number; hits: number; misses: number };
}> = z.object({
  ...identity,
  ready: z.boolean(),
  cache: z.object({ size: count, hits: count, misses: count }),
});
export function encodeVector(v: Float32Array): string {
  const bytes = new Uint8Array(v.byteLength),
    view = new DataView(bytes.buffer);
  v.forEach((n, i) => view.setFloat32(i * 4, n, true));
  const s = encodeBase64url(bytes).replaceAll("-", "+").replaceAll("_", "/");
  return s.padEnd(Math.ceil(s.length / 4) * 4, "=");
}
export function decodeVector(b64: string, dim: number): Float32Array | undefined {
  const bytes = decodeBase64url(b64.replaceAll("+", "-").replaceAll("/", "_"));
  if (bytes?.length !== dim * 4) return undefined;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const v = Float32Array.from({ length: dim }, (_, i) => view.getFloat32(i * 4, true));
  return v.every(Number.isFinite) ? v : undefined;
}
export function cosine(a: Float32Array, b: Float32Array): number {
  invariant(a.length === b.length, "dimension mismatch");
  let x = 0,
    y = 0,
    dot = 0;
  a.forEach((n, i) => {
    const m = b[i] ?? 0;
    x += n * n;
    y += m * m;
    dot += n * m;
  });
  return x && y ? dot / Math.sqrt(x * y) : 0;
}
export function normalize(v: Float32Array): Float32Array {
  const n = Math.sqrt(v.reduce((s, x) => s + x * x, 0));
  return n ? v.map((x) => x / n) : v;
}
