import { fakeClock } from "@keel-kit/base/testing/clock";
import { createFormatter, type Formatter, type Label } from "@keel-kit/copy";
import { InvariantError } from "@keel-kit/result/invariant";
import { describe, expect, it } from "vitest";
import { rowAccessibleName, rowNameParts, stateEntry } from "../src/index.ts";
import { registry } from "./support/registry.ts";

const text = (l: Label): string => ("data" in l ? l.data : l.key);
/** A count's label as a project writes it: a message whose plural variable takes the count. */
const files = (n: number): Label => ({ ns: "sample", key: "files", args: { n } });
const formatter: Formatter = {
  locale: "en",
  time: (d, style) => `${style}@${d.getTime()}`,
  count: (n) => `#${n}`,
  list: (items, style) => items.join(style === "unit" ? " | " : " & "),
};

describe("rowAccessibleName", () => {
  it("reads the title, the state's word and the facts, joined as a list", () => {
    const state = stateEntry(registry, { domain: "job", value: "running" });
    expect(rowAccessibleName(text, formatter, { data: "Report" }, state, [{ data: "main" }])).toBe(
      "Report | Running | main",
    );
  });

  it("joins the parts as a list of facts, with no 'and' before the last", () => {
    const en = createFormatter("en", fakeClock({ now: 0 }));
    const name = rowAccessibleName(text, en, { data: "Groceries" }, undefined, [
      { data: "Syncing" },
      { data: "1 hour ago" },
      { data: "3 items" },
    ]);
    expect(name).toBe("Groceries, Syncing, 1 hour ago, 3 items");
  });

  it("leaves out empty parts", () => {
    expect(rowAccessibleName(text, formatter, { data: "Report" }, undefined, [{ data: " " }])).toBe(
      "Report",
    );
  });
});

describe("rowNameParts", () => {
  it("takes the lead's state and words every fact through the Formatter", () => {
    const parts = rowNameParts(formatter, registry, {
      lead: { type: "status", state: { domain: "job", value: "failed" } },
      facts: [
        { type: "time", at: 60_000 },
        { type: "count", count: 3, label: files },
        { type: "status", state: { domain: "job", value: "queued" } },
      ],
      trail: { type: "fact", fact: { type: "code", code: { data: "v2" } } },
    });
    expect(parts.state?.code).toBe("ERR");
    expect(parts.facts).toEqual([
      { data: "relative@60000" },
      { ns: "sample", key: "files", args: { n: 3 } },
      { data: "Queued" },
      { data: "v2" },
    ]);
  });

  it("falls back to the trail's state, in the time style asked for", () => {
    const parts = rowNameParts(
      formatter,
      registry,
      {
        facts: [{ type: "time", at: 0 }],
        trail: { type: "status", state: { domain: "job", value: "queued" } },
      },
      "compact",
    );
    expect(parts).toEqual({ state: registry.states.job.queued, facts: [{ data: "compact@0" }] });
  });
});

describe("degraded data", () => {
  it.each([
    ["an inherited domain", { domain: "constructor", value: "name" }],
    ["an inherited value", { domain: "job", value: "hasOwnProperty" }],
    ["an unknown domain", { domain: "nowhere", value: "queued" }],
  ])("finds no state for %s", (_name, ref) => {
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- a state from data, as an untyped caller passes it
    expect(stateEntry(registry, ref as { domain: "job"; value: "queued" })).toBeUndefined();
  });

  it.each([null, "job", { domain: "job" }])("refuses %j as a state reference", (ref: unknown) => {
    const call = (): unknown => Reflect.apply(stateEntry, undefined, [registry, ref]);
    expect(call).toThrow(InvariantError);
    expect(call).toThrow(/stateEntry: .* is not a state reference \{ domain, value \}/);
  });

  it("names a row whose state or facts name no state, or carry a time that is not finite", () => {
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- a state from data, as an untyped caller passes it
    const proto = { domain: "job", value: "toString" } as unknown as {
      domain: "job";
      value: "queued";
    };
    const parts = rowNameParts(formatter, registry, {
      lead: { type: "status", state: proto },
      facts: [
        { type: "time", at: Number.NaN },
        { type: "status", state: proto },
        { type: "text", text: { data: "kept" } },
      ],
    });
    expect(parts).toEqual({ facts: [{ data: "kept" }] });
  });

  it("leaves out a time or a count that is not a finite number alike", () => {
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- an ISO time from JSON, as an untyped caller passes it
    const iso = { type: "time", at: "2026-01-01T00:00:00Z" } as unknown as {
      type: "time";
      at: number;
    };
    const parts = rowNameParts(formatter, registry, {
      facts: [
        iso,
        { type: "count", count: Number.NaN, label: files },
        { type: "count", count: Number.POSITIVE_INFINITY, label: files },
        { type: "count", count: 2, label: files },
      ],
    });
    expect(parts).toEqual({ facts: [files(2)] });
  });
});
