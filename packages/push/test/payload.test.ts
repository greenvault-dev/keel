import { describe, expect, it } from "vitest";
import {
  type PushPayload,
  payloadProblem,
  presenceReportSchema,
  pushPayloadSchema,
} from "../src/index.ts";

const schema = pushPayloadSchema(["open", "dismiss"]);
const base = { kind: "note", title: "T", body: "B", url: "/inbox" };

describe("pushPayloadSchema", () => {
  it("passes a payload with known actions unchanged", () => {
    const p = {
      ...base,
      tag: "chat-1",
      actions: [{ action: "open", title: "Open" }],
      data: { id: "1" },
    };
    expect(schema.parse(p)).toEqual(p);
  });

  it("drops actions outside actionIds, even one with an empty title", () => {
    const p = {
      ...base,
      actions: [
        { action: "open", title: "Open" },
        { action: "delete", title: "Delete" },
        { action: "other", title: "" },
      ],
    };
    expect(schema.parse(p).actions).toEqual([{ action: "open", title: "Open" }]);
  });

  it.each([[""], ["  "]])("refuses a known action with the title %j", (title) => {
    expect(schema.safeParse({ ...base, actions: [{ action: "open", title }] }).success).toBe(false);
  });

  it.each([
    ["//evil.example.com/x"],
    ["/\\evil.example.com"],
    ["https://evil.example.com/"],
    ["inbox"],
    ["/in\\box"],
    ["/in\nbox"],
    [""],
  ])("refuses the url %j", (url) => {
    expect(schema.safeParse({ ...base, url }).success).toBe(false);
  });

  it("refuses renotify without a tag", () => {
    expect(schema.safeParse({ ...base, renotify: true }).success).toBe(false);
    expect(schema.safeParse({ ...base, renotify: true, tag: "t" }).success).toBe(true);
  });

  it("refuses an empty kind and strips unknown fields", () => {
    expect(schema.safeParse({ ...base, kind: "" }).success).toBe(false);
    expect(schema.parse({ ...base, extra: 1 })).toEqual(base);
  });

  it("throws on an empty action id", () => {
    expect(() => pushPayloadSchema(["open", ""])).toThrow();
  });
});

describe("payloadProblem", () => {
  const p: PushPayload = { kind: "note", title: "T", body: "B", url: "/inbox" };

  it("passes what the schema passes", () => {
    expect(
      payloadProblem({ ...p, tag: "t", renotify: true, actions: [{ action: "a", title: "A" }] }),
    ).toBeUndefined();
  });

  it.each<[string, Partial<PushPayload>, string]>([
    ["renotify without a tag", { renotify: true }, "renotify: renotify needs a tag"],
    [
      "a protocol-relative url",
      { url: "//evil.example.com/x" },
      "url: url must be a same-origin path",
    ],
    [
      "an action of any id without a title",
      { actions: [{ action: "any", title: "" }] },
      "actions.0.title: an action needs a title",
    ],
  ])("names the problem of %s, as the schema refuses it", (_, change, problem) => {
    const bad = { ...p, ...change };
    expect(payloadProblem(bad)).toBe(problem);
    expect(pushPayloadSchema(["any"]).safeParse(bad).success).toBe(false);
  });
});

describe("presenceReportSchema", () => {
  it.each([
    [{ tab: "tab-1.a_b", visible: true }, true],
    [{ tab: "", visible: true }, false],
    [{ tab: "a".repeat(129), visible: true }, false],
    [{ tab: "a b", visible: true }, false],
    [{ tab: "a", visible: "yes" }, false],
    [{ tab: "a", visible: true, extra: 1 }, false],
  ])("checks %j", (v, ok) => {
    expect(presenceReportSchema.safeParse(v).success).toBe(ok);
  });
});
