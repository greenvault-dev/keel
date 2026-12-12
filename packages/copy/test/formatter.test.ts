import { fakeClock } from "@keel-kit/base/testing/clock";
import { isInvariantError } from "@keel-kit/result";
import { describe, expect, it } from "vitest";
import { createFormatter } from "../src/index.ts";

function thrown(fn: () => unknown): unknown {
  try {
    fn();
  } catch (e) {
    return e;
  }
  return undefined;
}

describe("createFormatter", () => {
  it("reads relative time from the injected clock as it moves", async () => {
    const clock = fakeClock({ now: Date.UTC(2026, 0, 1) });
    const f = createFormatter("en", clock, { timeZone: "UTC" });
    const d = new Date(Date.UTC(2026, 0, 1));
    expect(f.time(d, "relative")).toBe("now");
    await clock.advance(10 * 60_000);
    expect(f.time(d, "relative")).toBe("10 minutes ago");
  });

  it("treats an invalid locale, time zone or date as a bug", () => {
    const clock = fakeClock();
    expect(isInvariantError(thrown(() => createFormatter("not a tag", clock)))).toBe(true);
    expect(
      isInvariantError(thrown(() => createFormatter("en", clock, { timeZone: "Mars/Base" }))),
    ).toBe(true);
    const f = createFormatter("en", clock);
    expect(isInvariantError(thrown(() => f.time(new Date(Number.NaN), "clock")))).toBe(true);
  });
});
