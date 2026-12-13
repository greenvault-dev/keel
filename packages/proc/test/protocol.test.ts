import { describe, expect, it } from "vitest";
import {
  MAX_SOCKET_PATH,
  parseLine,
  refusal,
  sessionPaths,
  shortSocketDir,
  wireReplySchema,
  wireRequestSchema,
} from "../src/supervisor/protocol.ts";

describe("sessionPaths", () => {
  it("keeps the socket beside the record when the path fits", () => {
    const p = sessionPaths("/state/drive", "s1");
    expect([p.record, p.lock, p.socket.startsWith("/state/drive/sessions/")]).toEqual([
      "/state/drive/sessions/s1.json",
      "/state/drive/sessions/s1.lock",
      true,
    ]);
  });

  it("moves the socket to a short private directory when the state path is too deep", () => {
    const deep = `/${"d".repeat(120)}`;
    const a = sessionPaths(deep, "s1");
    expect(a.socket.startsWith(`${shortSocketDir()}/`)).toBe(true);
    expect(Buffer.byteLength(a.socket)).toBeLessThanOrEqual(MAX_SOCKET_PATH);
    expect(sessionPaths(deep, "s2").socket).not.toBe(a.socket);
    expect(sessionPaths(`${deep}x`, "s1").socket).not.toBe(a.socket);
  });
});

describe("the wire", () => {
  it.each<[string, string, boolean]>([
    [
      "a launch request",
      '{"id":1,"op":"launch","launch":{"name":"n","cmd":"c","args":[],"env":{}}}',
      true,
    ],
    ["a hold request", '{"id":2,"op":"hold","type":"sim","resource":"S1"}', true],
    ["an unknown op", '{"id":3,"op":"rm"}', false],
    ["a claim that is not one", '{"id":4,"op":"claim","claim":{"kind":"process"}}', false],
    ["not JSON", "{", false],
  ])("reads %s", (_name, line, valid) => {
    expect(parseLine(line, wireRequestSchema) !== undefined).toBe(valid);
  });

  it("reads a reply with an error", () => {
    expect(
      parseLine('{"id":1,"ok":false,"error":{"kind":"aborted","message":"m"}}', wireReplySchema),
    ).toEqual({
      id: 1,
      ok: false,
      error: { kind: "aborted", message: "m" },
    });
  });
});

describe("refusal", () => {
  it.each<[string, string, string | undefined]>([
    ["an unknown op", '{"id":3,"op":"nope"}', 'unknown request op "nope"'],
    ["a request without an op", '{"id":4}', "unknown request op null"],
    [
      "a claim request without its claim",
      '{"id":5,"op":"claim"}',
      'a "claim" request with missing',
    ],
    ["a line without an id", '{"op":"nope"}', undefined],
    ["not JSON", "{", undefined],
  ])("answers %s by its id, or not at all without one", (_name, line, message) => {
    const reply = refusal(line);
    if (message === undefined) {
      expect(reply).toBeUndefined();
      return;
    }
    expect(reply).toMatchObject({ ok: false, error: { kind: "invalid" } });
    expect(reply?.ok === false ? reply.error.message : "").toContain(message);
  });
});
