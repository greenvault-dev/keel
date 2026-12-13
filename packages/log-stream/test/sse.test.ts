import { describe, expect, it } from "vitest";
import {
  createSseDecoder,
  encodeSseComment,
  encodeSseEvent,
  readSseStream,
  type SseEvent,
} from "../src/sse.ts";

/** Decodes the text pushed in pieces of `size` characters. */
function decodeIn(text: string, size: number): SseEvent[] {
  const d = createSseDecoder();
  const out: SseEvent[] = [];
  for (let i = 0; i < text.length; i += size) out.push(...d.push(text.slice(i, i + size)));
  out.push(...d.end());
  return out;
}

describe("encodeSseEvent", () => {
  it("writes retry, id and one data line per line", () => {
    expect(encodeSseEvent({ data: "a\nb", id: "e.1", retry: 3000 })).toBe(
      "retry: 3000\nid: e.1\ndata: a\ndata: b\n\n",
    );
  });
  it.each([
    [{ data: "x", id: "a\nb" }],
    [{ data: "x", event: "a\rb" }],
    [{ data: "x", id: "a\0b" }],
    [{ data: "x", retry: -1 }],
  ])("refuses a field that breaks the framing: %j", (e) => {
    expect(() => encodeSseEvent(e)).toThrow(RangeError);
  });
  it("writes a comment", () => {
    expect(encodeSseComment()).toBe(":\n\n");
    expect(encodeSseComment("ka")).toBe(": ka\n\n");
  });
});

describe("createSseDecoder", () => {
  const stream =
    String.fromCharCode(0xfeff) +
    'retry: 3000\ndata: {"t":"hello"}\n\n: keep-alive\n\nid: e.2\r\ndata: one\r\ndata: two\r\n\r\nevent: x\rdata:three\r\r';
  const expected: SseEvent[] = [
    { data: '{"t":"hello"}', retry: 3000 },
    { data: "one\ntwo", id: "e.2" },
    { data: "three", event: "x" },
  ];

  it.each([1, 2, 3, 7, 1000])("decodes the same events from pieces of %i characters", (size) => {
    expect(decodeIn(stream, size)).toEqual(expected);
  });

  it("drops an event without its closing blank line at the end", () => {
    expect(decodeIn("data: a\n\ndata: cut", 4)).toEqual([{ data: "a" }]);
  });

  it("ignores a block without data, an unknown field and a malformed retry", () => {
    expect(decodeIn("id: 1\n\nfoo: bar\nretry: x1\ndata: y\n\n", 5)).toEqual([{ data: "y" }]);
  });
});

describe("readSseStream", () => {
  it("decodes UTF-8 split inside a character and stops when asked", async () => {
    const bytes = new TextEncoder().encode("data: é1\n\ndata: 2\n\ndata: 3\n\n");
    const body = new ReadableStream<Uint8Array>({
      start(c) {
        for (const b of bytes) c.enqueue(new Uint8Array([b]));
        c.close();
      },
    });
    const seen: string[] = [];
    await readSseStream(body, (e) => {
      seen.push(e.data);
      return seen.length < 2;
    });
    expect(seen).toEqual(["é1", "2"]);
  });
});
