import { describe, expect, it } from "vitest";
import { isLabel } from "../src/index.ts";

describe("isLabel", () => {
  it.each([
    ["words as data", { data: "Inbox" }, true],
    ["a message reference", { ns: "app", key: "title" }, true],
    ["a message reference with args", { ns: "app", key: "count", args: { n: 2 } }, true],
    ["data that is not a string", { data: 1 }, false],
    ["data next to a reference", { data: 1, ns: "app", key: "title" }, false],
    ["a reference without a key", { ns: "app" }, false],
    ["words next to a reference", { data: "Inbox", ns: "app", key: "title" }, false],
    ["words next to a key alone", { data: "Inbox", key: "title" }, false],
    ["an empty ns", { ns: "", key: "title" }, false],
    ["a blank key", { ns: "app", key: "  " }, false],
    ["args that are not an object", { ns: "app", key: "k", args: [1] }, false],
    ["a string", "Inbox", false],
    ["null", null, false],
    ["an array", [], false],
  ])("%s: %s", (_name, value, expected) => {
    expect(isLabel(value)).toBe(expected);
  });
});
