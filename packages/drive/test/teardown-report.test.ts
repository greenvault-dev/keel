import { describe, expect, it } from "vitest";
import { notStopped, TEARDOWN_OUTCOMES, type TeardownItem } from "../src/index.ts";

describe("notStopped", () => {
  it("lists the failed and kept items, and nothing else", () => {
    const items: TeardownItem[] = TEARDOWN_OUTCOMES.map((outcome) => ({
      what: `process ${outcome}`,
      outcome,
    }));
    expect(notStopped({ items, complete: false }).map((i) => i.outcome)).toEqual([
      "kept",
      "failed",
    ]);
  });

  it("is empty when everything stopped or was already gone, and not for a complete report with a kept item", () => {
    const stopped: TeardownItem[] = [
      { what: "process a", outcome: "stopped" },
      { what: "dir b", outcome: "already-gone" },
    ];
    expect(notStopped({ items: stopped, complete: true })).toEqual([]);
    const adopted = [...stopped, { what: "sim c", outcome: "kept", reason: "adopted" } as const];
    expect(notStopped({ items: adopted, complete: true })).toEqual([adopted[2]]);
  });
});
