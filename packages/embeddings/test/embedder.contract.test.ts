import { systemClock } from "@keel-kit/base";
import { fakeClock } from "@keel-kit/base/testing/clock";
import { vitestApi } from "@keel-kit/contract-kit/vitest";
import { expect, it } from "vitest";
import { createEmbedClient } from "../src/client.ts";
import { createEmbedHandler } from "../src/server.ts";
import { hashEmbedder } from "../src/testing/embedder.ts";
import { describeEmbedderConformance } from "../src/testing.ts";

const expectModel = { model: "test", dim: 24 };
describeEmbedderConformance(() => hashEmbedder(expectModel), vitestApi);
function example() {
  const handler = createEmbedHandler({
    embedder: hashEmbedder(expectModel),
    cacheEntries: 2,
    maxBodyBytes: 128,
    maxQueue: 1,
    maxTexts: 3,
    maxTextChars: 40,
  });
  const options = {
    fetch: (u: RequestInfo | URL, init?: RequestInit) => handler.fetch(new Request(u, init)),
    clock: systemClock,
    url: "http://127.0.0.1",
    expect: expectModel,
    timeoutMs: 1000,
  };
  return { handler, options, client: createEmbedClient(options) };
}
describeEmbedderConformance(() => {
  const { handler, client } = example();
  handler.markReady();
  return client;
}, vitestApi);
it("keeps readiness, deduplication and model identity across the wire", async () => {
  const { handler, options, client } = example();
  expect(await client.health()).toMatchObject({ error: { kind: "not_ready" } });
  handler.markReady();
  await client.embed(["a", "a", "b"]);
  await client.embed(["a"]);
  expect(await (await options.fetch(options.url + "/health")).json()).toMatchObject({
    cache: { hits: 1, misses: 2, size: 2 },
  });
  expect(
    await createEmbedClient({ ...options, expect: { ...expectModel, dim: 2 } }).embed(["a"]),
  ).toMatchObject({ error: { kind: "mismatch" } });
  for (const [body, status] of [
    ["{", 400],
    ["x".repeat(129), 413],
  ] as const)
    expect((await options.fetch(options.url + "/embed", { method: "POST", body })).status).toBe(
      status,
    );
});
it("times out a hung call and rejects short vectors", async () => {
  const { options } = example(),
    clock = fakeClock();
  const p = createEmbedClient({ ...options, clock, fetch: () => new Promise(() => {}) }).embed([
    "a",
  ]);
  await clock.advance(1000);
  expect(await p).toMatchObject({ error: { kind: "timeout" } });
  expect(
    await createEmbedClient({
      ...options,
      fetch: async () => Response.json({ ...expectModel, vectors: [[1]] }),
    }).embed(["a"]),
  ).toMatchObject({ error: { kind: "bad_reply" } });
});

const dir = process.env["KEEL_MINILM_DIR"];
if (dir) {
  const load = async () => {
    const { miniLM, loadOnnxEmbedder } = await import("../src/onnx.ts");
    const result = await loadOnnxEmbedder(dir, miniLM, { batch: 8 });
    if (!result.ok) throw new Error(result.error.message);
    return result.value;
  };
  describeEmbedderConformance(load, vitestApi);
  it("matches a manually tokenized reference and refuses altered checksums", async () => {
    const { miniLM, loadOnnxEmbedder } = await import("../src/onnx.ts");
    const { cosine } = await import("../src/index.ts");
    const { readFileSync } = await import("node:fs");
    const reference: number[] = JSON.parse(
      readFileSync(new URL("blue-water.json", import.meta.url), "utf8"),
    );
    const r = await (await load()).embed(["blue water"]);
    if (!r.ok || !r.value.vectors[0]) throw new Error("inference failed");
    expect(cosine(r.value.vectors[0], Float32Array.from(reference))).toBeGreaterThanOrEqual(0.999);
    for (const name of ["model", "tokenizer"] as const) {
      const altered = structuredClone(miniLM);
      altered.files[name].sha256 = "0".repeat(64);
      expect(await loadOnnxEmbedder(dir, altered, { batch: 8 })).toMatchObject({
        error: { kind: "checksum" },
      });
    }
  });
}
it("passes no receiver to browser fetch", async () => {
  const { handler, options } = example();
  handler.markReady();
  const client = createEmbedClient({
    ...options,
    fetch(this: void, url, init) {
      expect(this).toBeUndefined();
      return options.fetch(url, init);
    },
  });
  expect((await client.health()).ok).toBe(true);
});
it("limits inference to one batch and refuses work beyond the waiting limit", async () => {
  const entered = Promise.withResolvers<void>(),
    release = Promise.withResolvers<void>();
  const local = hashEmbedder(expectModel);
  const handler = createEmbedHandler({
    embedder: {
      ...local,
      async embed(texts, signal) {
        entered.resolve();
        await release.promise;
        return local.embed(texts, signal);
      },
    },
    cacheEntries: 1,
    maxBodyBytes: 256,
    maxTexts: 3,
    maxTextChars: 10,
    maxQueue: 0,
  });
  handler.markReady();
  const post = () =>
    handler.fetch(
      new Request("http://127.0.0.1/embed", {
        method: "POST",
        body: JSON.stringify({ texts: ["one"] }),
      }),
    );
  const one = post();
  await entered.promise;
  try {
    expect(await (await post()).json()).toMatchObject({ error: "busy" });
  } finally {
    release.resolve();
  }
  expect((await one).status).toBe(200);
});
