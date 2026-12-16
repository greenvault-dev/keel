import { err, ok } from "@keel-kit/result";
import { type Embedder, EmbedFailures, normalize } from "../index.ts";
export function hashEmbedder({ model, dim }: { model: string; dim: number }): Embedder {
  return {
    model,
    dim,
    async embed(texts, signal) {
      if (signal?.aborted) return err(EmbedFailures.make("aborted", "Cancelled"));
      return ok({
        model,
        vectors: texts.map((text) => {
          let seed = 2166136261;
          for (const c of text) seed = Math.imul(seed ^ c.charCodeAt(0), 16777619);
          return normalize(
            Float32Array.from({ length: dim }, () => {
              seed = (Math.imul(seed, 1664525) + 1013904223) | 0;
              return seed / 2147483648;
            }),
          );
        }),
      });
    },
  };
}
