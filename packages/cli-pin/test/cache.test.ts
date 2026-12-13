import { describe, expect, it } from "vitest";
import { defaultCacheRoot, defaultLockRoot } from "../src/index.ts";

describe("default roots", () => {
  it.each([
    ["the home defaults", {}, "/h/.cache/keel/cli-pin", "/h/.local/state/keel/cli-pin/locks"],
    [
      "the XDG folders",
      { XDG_CACHE_HOME: "/xc", XDG_STATE_HOME: "/xs" },
      "/xc/keel/cli-pin",
      "/xs/keel/cli-pin/locks",
    ],
  ])("follow %s; locks are state, never cache", (_name, env, cache, locks) => {
    expect(defaultCacheRoot(env, "/h")).toBe(cache);
    expect(defaultLockRoot(env, "/h")).toBe(locks);
    expect(locks.startsWith(cache)).toBe(false);
  });
});
