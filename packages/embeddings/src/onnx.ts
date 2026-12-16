/// <reference types="node" />
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { Tokenizer } from "@huggingface/tokenizers";
import {
  defineFailures,
  err,
  type FailureOf,
  type Failures,
  invariant,
  ok,
  type Result,
} from "@keel-kit/result";
import { InferenceSession, Tensor } from "onnxruntime-node";
import { z } from "zod";
import { type Embedder, EmbedFailures as F, type ModelSpec, normalize } from "./index.ts";

const schema = z.object({ file: z.string() });
export const OnnxLoadFailures: Failures<{ checksum: { file: string }; load: { file: string } }> =
  defineFailures({ checksum: schema, load: schema });
export type OnnxLoadFailure = FailureOf<typeof OnnxLoadFailures>;
export const miniLM: ModelSpec = {
  id: "Xenova/all-MiniLM-L6-v2",
  revision: "751bff37182d3f1213fa05d7196b954e230abad9",
  dim: 384,
  maxTokens: 256,
  pooling: "mean",
  normalize: true,
  files: {
    model: {
      name: "onnx/model_quantized.onnx",
      sha256: "afdb6f1a0e45b715d0bb9b11772f032c399babd23bfc31fed1c170afc848bdb1",
    },
    tokenizer: {
      name: "tokenizer.json",
      sha256: "da0e79933b9ed51798a3ae27893d3c5fa4a201126cef75586296df9b4d2c62a0",
    },
  },
};
export async function loadOnnxEmbedder(
  dir: string,
  spec: ModelSpec,
  { batch }: { batch: number },
): Promise<Result<Embedder, OnnxLoadFailure>> {
  const { id: model, dim, files, maxTokens } = spec;
  let file = files.tokenizer.name;
  async function verify(f: ModelSpec["files"]["model"]) {
    file = f.name;
    const bytes = await readFile(join(dir, file));
    return createHash("sha256").update(bytes).digest("hex") === f.sha256 ? bytes : undefined;
  }
  try {
    const json = await verify(files.tokenizer);
    if (!json) return err(OnnxLoadFailures.make("checksum", "Tokenizer checksum", { file }));
    const weights = await verify(files.model);
    if (!weights) return err(OnnxLoadFailures.make("checksum", "Model checksum", { file }));
    invariant(
      Number.isSafeInteger(batch) && batch > 0 && maxTokens >= 2 && dim > 0,
      "invalid batch or shape",
    );
    file = files.tokenizer.name;
    const tokenizer = new Tokenizer(JSON.parse(json.toString()), {});
    file = files.model.name;
    const session = await InferenceSession.create(new Uint8Array(weights), {
      executionProviders: ["cpu"],
      intraOpNumThreads: 1,
    });
    const embedder: Embedder = {
      model,
      dim,
      async embed(texts, signal) {
        try {
          const vectors: Float32Array[] = [];
          const rows = texts
            .map((text, i) => {
              const { ids } = tokenizer.encode(text);
              if (ids.length > maxTokens) ids.splice(maxTokens - 1, ids.length - maxTokens);
              return { ids, i };
            })
            .toSorted((a, b) => a.ids.length - b.ids.length);
          for (let start = 0; start < rows.length; start += batch) {
            if (signal?.aborted) return err(F.make("aborted", "Cancelled"));
            const slice = rows.slice(start, start + batch),
              width = slice.at(-1)?.ids.length ?? 0;
            const tensor = (kind: string) =>
              new Tensor(
                "int64",
                BigInt64Array.from(
                  slice.flatMap(({ ids }) =>
                    Array.from({ length: width }, (_, j) =>
                      BigInt(
                        kind === "input_ids"
                          ? (ids[j] ?? 0)
                          : Number(kind === "attention_mask" && j < ids.length),
                      ),
                    ),
                  ),
                ),
                [slice.length, width],
              );
            const output = await session.run(
              Object.fromEntries(session.inputNames.map((k) => [k, tensor(k)])),
            );
            const hidden = output["last_hidden_state"];
            invariant(
              hidden?.dims[2] === dim && hidden.data instanceof Float32Array,
              "invalid hidden state",
            );
            const data = hidden.data;
            slice.forEach(({ i, ids }, r) => {
              const v = new Float32Array(dim),
                count = spec.pooling === "cls" ? 1 : ids.length;
              for (let j = 0; j < count; j++)
                for (let k = 0; k < dim; k++)
                  v[k] = (v[k] ?? 0) + (data[(r * width + j) * dim + k] ?? 0) / count;
              vectors[i] = spec.normalize ? normalize(v) : v;
            });
          }
          return signal?.aborted ? err(F.make("aborted", "Cancelled")) : ok({ model, vectors });
        } catch {
          return err(F.make("bad_reply", "Inference failed"));
        }
      },
    };
    const warm = await embedder.embed(["warm up"]);
    if (!warm.ok) {
      await session.release();
      return err(OnnxLoadFailures.make("load", "Warm-up failed", { file }));
    }
    return ok(embedder);
  } catch {
    return err(OnnxLoadFailures.make("load", "Could not load embedding files", { file }));
  }
}
