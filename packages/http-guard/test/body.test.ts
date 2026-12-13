import { describe, expect, it } from "vitest";
import { readCappedText } from "../src/index.ts";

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
