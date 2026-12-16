# @keel-kit/embeddings

## Purpose

Serve local CPU text embeddings through a fetch handler and a client that verifies model ID, dimension and every vector.

## Install

Install `@keel-kit/embeddings` and peers. Only the Node `./onnx` subpath imports the native runtime and tokenizer. The CPU build uses prebuilt libraries. Provision both files from `https://huggingface.co/<id>/resolve/<revision>/<name>` using the exact `miniLM` specification, preserving the onnx directory. Set KEEL_MINILM_DIR to the resulting folder. The loader verifies both hashes and warms up before returning.

## API

```js
import { loadOnnxEmbedder, miniLM } from "@keel-kit/embeddings/onnx";
import { createEmbedHandler } from "@keel-kit/embeddings/server";
import { createEmbedClient } from "@keel-kit/embeddings/client";
import { systemClock } from "@keel-kit/base";
const loaded = await loadOnnxEmbedder(process.env.KEEL_MINILM_DIR, miniLM, { batch: 16 });
if (!loaded.ok) throw new Error(loaded.error.message);
const server = createEmbedHandler({ embedder: loaded.value, cacheEntries: 128, maxTexts: 32, maxTextChars: 2000, maxBodyBytes: 300000, maxQueue: 4 });
server.markReady();
const client = createEmbedClient({ clock: systemClock, fetch: (url, init) => server.fetch(new Request(url, init)), url: "http://127.0.0.1", timeoutMs: 2000, expect: { model: miniLM.id, dim: miniLM.dim } });
const result = await client.embed(["blue water", "open sea"]);
if (result.ok) console.log(result.value.vectors[0].length);
```

## Seams

Mount the handler on a trusted local transport for GET /health and POST /embed. Choose JSON arrays or little-endian float32 in base64. Publish readiness after warm-up. Bound the queue and cache per process. Pin a new model ID when changing the vector space, even for the same dimension.

## Testing

Run `describeEmbedderConformance` with a normalized embedder. Set KEEL_MINILM_DIR for the Node contract, reference vector and checksum tests. The reference uses the four vocabulary IDs for the start token, blue, water and separator, with a direct ONNX run and independent reduction.

## Lessons

Batch by length, keep the final separator on truncation and mean-pool only unpadded positions. Restore input order before returning vectors. Rebuild indexes on model changes.
