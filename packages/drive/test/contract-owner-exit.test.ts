// The contract's owner-exit case can fail: with NEEDS_OWNER mapped to exit 1 instead of 10, it turns red.
import { isDeepStrictEqual } from "node:util";
import type { CaseContext } from "@keel-kit/contract-kit";
import { describe, expect, it, vi } from "vitest";
import { driverContract } from "../src/testing.ts";
import { fakeSubject } from "./support/screens.ts";

vi.mock("../src/failures.ts", async (importOriginal) => {
  const real = await importOriginal<typeof import("../src/failures.ts")>();
  return {
    ...real,
    exitOf: (kind: Parameters<typeof real.exitOf>[0]) =>
      kind === "NEEDS_OWNER" ? 1 : real.exitOf(kind),
    exitOfFailure: (f: Parameters<typeof real.exitOfFailure>[0]) =>
      f.kind === "NEEDS_OWNER" ? 1 : real.exitOfFailure(f),
  };
});

describe("driverContract with owner states mapped to the wrong exit", () => {
  it("fails the owner-exit case", async () => {
    const c = driverContract.cases.find((k) => k.name.startsWith("owner kinds map to exit 10"));
    expect(c).toBeDefined();
    const failed: string[] = [];
    const ctx: CaseContext = {
      signal: new AbortController().signal,
      onCleanup: () => {},
      equal: (actual, expected, label) => {
        if (!isDeepStrictEqual(actual, expected)) failed.push(label ?? "equal");
      },
    };
    await c?.run(fakeSubject(), ctx);
    expect(failed).toContain("NEEDS_OWNER exits 10");
    expect(failed).toContain("device-locked: envelope exits 10");
  });
});
