import { describe, expect, it } from "vitest";
import { z } from "zod";
import { HttpFailures, httpErrorCatalog, readCappedText, readJson } from "../src/index.ts";

/** A POST of a streamed body; RequestInit types lack `duplex`, which a stream body needs. */
const STREAM_INIT = { duplex: "half" };
const streamRequest = (body: ReadableStream<Uint8Array>): Request =>
  new Request("http://localhost/in", { method: "POST", body, ...STREAM_INIT });

const post = (body: string): Request =>
  new Request("http://localhost/in", { method: "POST", body });

/** A body of `text` in pieces of `size` characters, with no Content-Length; counts what was pulled. */
function streamed(text: string, size: number): { request: Request; pulled: () => number } {
  let at = 0;
  let pulled = 0;
  const body = new ReadableStream<Uint8Array>({
    pull(controller) {
      if (at >= text.length) {
        controller.close();
        return;
      }
      const part = new TextEncoder().encode(text.slice(at, at + size));
      at += size;
      pulled += part.byteLength;
      controller.enqueue(part);
    },
  });
  const request = streamRequest(body);
  return { request, pulled: () => pulled };
}

describe("readCappedText", () => {
  it("reads a body at or under the cap as text, and a request without a body as empty", async () => {
    expect(await readCappedText(post("héllo"), 6)).toEqual({ ok: true, value: "héllo" });
    expect(await readCappedText(new Request("http://localhost/in"), 0)).toEqual({
      ok: true,
      value: "",
    });
  });

  it("refuses a declared Content-Length over the cap before reading", async () => {
    const request = new Request("http://localhost/in", {
      method: "POST",
      body: "x".repeat(11),
      headers: { "content-length": "11" },
    });
    const read = await readCappedText(request, 10);
    expect(read.ok ? "ok" : read.error.kind).toBe("body_too_large");
    expect(request.bodyUsed).toBe(false);
  });

  it("stops reading a body without a length once the count passes the cap", async () => {
    const { request, pulled } = streamed("x".repeat(10_000), 100);
    const read = await readCappedText(request, 250);
    expect(read.ok ? "ok" : read.error.kind).toBe("body_too_large");
    expect(pulled()).toBeLessThan(1_000);
  });

  it("rejects unchanged when the body stream itself fails, and throws on a bad limit", async () => {
    const boom = new Error("socket reset");
    const body = new ReadableStream<Uint8Array>({
      pull(controller) {
        controller.error(boom);
      },
    });
    const request = streamRequest(body);
    await expect(readCappedText(request, 10)).rejects.toBe(boom);
    await expect(readCappedText(new Request("http://localhost/in"), -1)).rejects.toThrow();
  });
});

const kind = (r: { ok: boolean; error?: { kind: string } }): string =>
  r.ok ? "ok" : (r.error?.kind ?? "");

describe("readJson", () => {
  const schema = z.object({ items: z.array(z.object({ id: z.string() })) });

  it("parses a JSON body, and with a schema returns the parsed value", async () => {
    expect(await readJson(post('{"a":[1]}'), 100)).toEqual({ ok: true, value: { a: [1] } });
    expect(await readJson(post('{"items":[{"id":"x"}],"extra":1}'), 100, schema)).toEqual({
      ok: true,
      value: { items: [{ id: "x" }] },
    });
  });

  it("refuses a body that is not JSON, an empty body included, as malformed_json (400)", async () => {
    for (const body of ['{"a":', "", "nope"]) {
      const r = await readJson(post(body), 100);
      expect(kind(r)).toBe("malformed_json");
      if (!r.ok) {
        expect(HttpFailures.is(r.error)).toBe(true);
        expect(r.error.cause).toBeInstanceOf(SyntaxError);
        expect(httpErrorCatalog.status(r.error)).toBe(400);
        expect(await httpErrorCatalog.response(r.error).json()).toEqual({
          error: "malformed_json",
          message: "the body is not valid JSON",
        });
      }
    }
    expect(kind(await readJson(new Request("http://localhost/in"), 100))).toBe("malformed_json");
  });

  it("refuses a body that misses its schema as invalid_body naming the first issue's path", async () => {
    const r = await readJson(post('{"items":[{"id":"x"},{"id":2}]}'), 100, schema);
    expect(r.ok ? undefined : r.error).toMatchObject({ kind: "invalid_body", field: "items.1.id" });
    const top = await readJson(post("[]"), 100, schema);
    expect(top.ok ? undefined : top.error).toMatchObject({ kind: "invalid_body" });
    expect(top.ok ? undefined : Object.hasOwn(top.error, "field")).toBe(false);
  });

  it("names an extra property on a strict object as the field, at the top level and nested", async () => {
    const strict = z.strictObject({ items: z.array(z.strictObject({ id: z.string() })) });
    const top = await readJson(post('{"items":[],"extra":1}'), 100, strict);
    expect(top.ok ? undefined : top.error).toMatchObject({ kind: "invalid_body", field: "extra" });
    const nested = await readJson(post('{"items":[{"id":"a","more":true}]}'), 100, strict);
    expect(nested.ok ? undefined : nested.error).toMatchObject({
      kind: "invalid_body",
      field: "items.0.more",
    });
  });

  it("refuses a body past the cap as body_too_large before parsing", async () => {
    expect(kind(await readJson(post(`"${"x".repeat(20)}"`), 10))).toBe("body_too_large");
  });
});
