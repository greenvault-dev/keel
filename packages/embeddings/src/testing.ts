import { type Contract, defineContract, runContract, type TestApi } from "@keel-kit/contract-kit";
import { cosine, type Embedder } from "./index.ts";
export const embedderContract: Contract<Embedder> = defineContract<Embedder>("embedder", [
  {
    name: "normalized, ordered batch",
    async run(e, ctx) {
      const r = await e.embed(["rain", "sailing in the wind", "rain"]);
      if (!r.ok) throw new Error(r.error.kind);
      ctx.equal(r.value.model, e.model);
      ctx.equal(r.value.vectors.length, 3);
      for (const v of r.value.vectors) {
        ctx.equal(v.length, e.dim);
        ctx.equal(Math.abs(v.reduce((n, x) => n + x * x, 0) - 1) < 1e-5, true);
      }
      const [a, b, c] = r.value.vectors;
      ctx.equal(!!a && !!b && !!c && cosine(a, c) > 0.999 && cosine(a, b) < 0.999, true);
    },
  },
  {
    name: "abort",
    async run(e, ctx) {
      const r = await e.embed(["rain"], AbortSignal.abort());
      ctx.equal(!r.ok && r.error.kind, "aborted");
    },
  },
]);
export function describeEmbedderConformance(
  make: () => Embedder | Promise<Embedder>,
  api: TestApi,
): void {
  runContract(embedderContract, make, api);
}
