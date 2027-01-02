import { describe, expect, it } from "vitest";
import { search } from "../src/index.ts";

const names = (query: string, count: number) =>
  search(query)
    .filter((hit) => hit.kind !== "example")
    .slice(0, count)
    .map((hit) => hit.name);

describe("search", () => {
  // The words of somebody who has never seen the package list.
  it.each([
    ["sign in with face id", "auth-passkey"],
    ["fingerprint login", "auth-passkey"],
    ["daily limit on ai cost per team", "model-budget"],
    ["token usage cost", "model-budget"],
    ["resume streamed answer after connection drop", "log-stream"],
    ["screenshot of iphone", "ios-device"],
    ["dark mode", "theme"],
    ["file upload", "FileDrop"],
    ["modal dialog", "Sheet"],
    ["html to pdf", "browser"],
    ["background job queue", "jobs-postgres"],
    ["rate limit requests", "http-guard"],
    ["retry with backoff", "base"],
    ["error tracking", "client-health"],
  ])("answers %j with %s", (query, owner) => {
    expect(names(query, 2)).toContain(owner);
  });

  it.each([
    "date picker",
    "stripe payments",
    "card payment",
    "calendar",
    "graphql server",
    "kubernetes helm",
    "debounce",
    "how do I",
    "",
  ])("finds nothing for %j", (query) => {
    expect(search(query)).toEqual([]);
  });

  it("finds a word that is still being typed", () => {
    expect(names("passk", 1)).toEqual(["auth-passkey"]);
  });
});
