import { isDeepStrictEqual } from "node:util";
import { describe, expect, it } from "vitest";
import { CONTRACTS, edgeArms, PRIMITIVE_IDS, rowActions } from "../src/index.ts";
import {
  axisValues,
  baseState,
  forbiddenPairs,
  HARNESS_STEPS,
  harnessStep,
  SAMPLE_REGISTRY,
  SPECIMEN_NOW,
  SPECIMENS,
} from "../src/specimens.ts";

/** States no prop can reach: only a pointer, a key, a timer or a Highlighter sets them. */
const HARNESS_ONLY = [
  "dismissing",
  "dragging",
  "entering",
  "focused",
  "held",
  "highlight",
  "leaving",
  "minimized",
  "over",
  "paging",
  "pinned",
  "pressed",
  "settling",
  "sheeted",
  "sticky",
];

/** A part's state the base specimen already shows (one option selected, one tab disabled). */
const SHOWN_BY_BASE = ["segmented:selected", "tabs:selected", "tabs:disabled"];

/** The registry key a specimen's props carry on a registry-driven axis. */
function registryKey(s: (typeof SPECIMENS)[number]): unknown {
  if (s.id === "row") return s.props.kind;
  if (s.id === "status-mark") return s.props.state.domain;
  if (s.id === "message") return s.props.speaker;
  return undefined;
}

describe("SPECIMENS", () => {
  it("names every specimen once", () => {
    const names = SPECIMENS.map((s) => s.name);
    expect(new Set(names).size).toBe(names.length);
  });

  it.each(PRIMITIVE_IDS)("%s shows every variant × state and every size", (id) => {
    const mine = SPECIMENS.filter((s) => s.id === id);
    const c = CONTRACTS[id];
    const variants = axisValues(id);
    const forbidden = forbiddenPairs(id);
    const want =
      variants.length === 0
        ? c.states.map((state) => `null:${state}`)
        : variants.flatMap((v) =>
            c.states.flatMap((state) =>
              forbidden.includes(`${v}:${state}`) ? [] : [`${v}:${state}`],
            ),
          );
    const pairs = mine.filter((s) => s.size === null).map((s) => `${s.variant}:${s.state}`);
    expect(pairs.toSorted()).toEqual(want.toSorted());
    expect(mine.flatMap((s) => (s.size === null ? [] : [s.size]))).toEqual([...c.sizes]);
  });

  it("forbids only pairs of real variants and states", () => {
    for (const id of PRIMITIVE_IDS) {
      const states: readonly string[] = CONTRACTS[id].states;
      for (const pair of forbiddenPairs(id)) {
        const [variant = "", state = ""] = pair.split(":");
        expect([id, axisValues(id).includes(variant), states.includes(state)]).toEqual([
          id,
          true,
          true,
        ]);
      }
    }
  });

  it("reaches a registry-driven axis through the sample registry's keys", () => {
    expect(axisValues("row")).toEqual(Object.keys(SAMPLE_REGISTRY.rowKinds));
    expect(axisValues("status-mark")).toEqual(["job", "link"]);
    expect(axisValues("message")).toEqual(["person", "assistant", "system"]);
    for (const s of SPECIMENS) {
      if (s.variant === null || CONTRACTS[s.id].registry === null) continue;
      expect([s.name, registryKey(s)]).toEqual([s.name, s.variant]);
    }
  });

  it("sets the variant prop each variant specimen names", () => {
    for (const s of SPECIMENS) {
      const axis = CONTRACTS[s.id].axis;
      if (s.variant === null || axis === null || CONTRACTS[s.id].registry !== null) continue;
      expect([s.name, Reflect.get(s.props, axis)]).toEqual([s.name, s.variant]);
    }
  });

  it("sets the size prop each size specimen names", () => {
    for (const s of SPECIMENS) {
      if (s.size === null) continue;
      expect([s.name, Reflect.get(s.props, "size")]).toEqual([s.name, s.size]);
    }
  });

  it("changes the props for every state they reach beyond the base state", () => {
    const unchanged: string[] = [];
    for (const s of SPECIMENS) {
      const at = baseState(s.id);
      if (s.size !== null || s.drive === "harness" || s.state === at) continue;
      if (SHOWN_BY_BASE.includes(`${s.id}:${s.state}`)) continue;
      const base = SPECIMENS.find(
        (b) => b.id === s.id && b.variant === s.variant && b.size === null && b.state === at,
      );
      if (base === undefined || isDeepStrictEqual(s.props, base.props)) unchanged.push(s.name);
    }
    expect(unchanged).toEqual([]);
  });

  it("drives through the harness exactly the states no prop can reach", () => {
    const harness = new Set(SPECIMENS.filter((s) => s.drive === "harness").map((s) => s.state));
    expect([...harness].toSorted()).toEqual(
      [...HARNESS_ONLY, "armed", "error", "loading", "open"].toSorted(),
    );
    const byProps = SPECIMENS.filter(
      (s) => HARNESS_ONLY.includes(s.state) && s.drive !== "harness",
    ).map((s) => s.name);
    expect(byProps).toEqual([]);
  });

  it("says how the harness reaches every state it drives, and only those", () => {
    const missing = SPECIMENS.filter((s) => s.drive === "harness" && s.how === null).map(
      (s) => s.name,
    );
    expect(missing).toEqual([]);
    expect(SPECIMENS.filter((s) => s.drive === "props" && s.how !== null)).toEqual([]);
    const driven = new Set(
      SPECIMENS.filter((s) => s.drive === "harness").map((s) => `${s.id}:${s.state}`),
    );
    const states = new Set([...driven].map((pair) => pair.slice(pair.indexOf(":") + 1)));
    const unused = Object.keys(HARNESS_STEPS).filter((key) => !driven.has(key) && !states.has(key));
    expect(unused).toEqual([]);
    expect(harnessStep("row", "armed")).toBe(HARNESS_STEPS["row:armed"]);
    expect(harnessStep("button", "pressed")).toBe(HARNESS_STEPS.pressed);
    expect(harnessStep("button", "toString")).toBe(null);
  });

  it("writes every time at SPECIMEN_NOW", () => {
    const row = SPECIMENS.find((s) => s.id === "row");
    const facts = row?.id === "row" ? (row.props.facts ?? []) : [];
    expect(facts.find((f) => f.type === "time")).toEqual({ type: "time", at: SPECIMEN_NOW });
    const message = SPECIMENS.find((s) => s.id === "message");
    expect(message?.id === "message" ? message.props.at : undefined).toBe(SPECIMEN_NOW);
  });

  it("heads each speaker's message with that speaker's label", () => {
    const messages = SPECIMENS.flatMap((s) => (s.id === "message" ? [s.props] : []));
    expect(new Set(messages.map((p) => p.speaker)).size).toBe(
      Object.keys(SAMPLE_REGISTRY.speakers).length,
    );
    for (const p of messages) expect(p.title).toEqual(SAMPLE_REGISTRY.speakers[p.speaker].label);
  });

  it("shows every highlight specimen with an anchor for the Highlighter", () => {
    const highlights = SPECIMENS.filter((s) => s.state === "highlight");
    expect(highlights.length).toBeGreaterThan(0);
    for (const s of highlights) {
      expect([s.name, s.drive, Reflect.has(s.props, "anchor")]).toEqual([s.name, "harness", true]);
    }
  });

  it("asks the harness for a row's swipe state only on a kind that can reach it", () => {
    // HARNESS_STEPS: open needs a side with actions, armed an edge that arms, leaving an arming remove edge.
    const reaches = {
      open: (side: ReturnType<typeof rowActions>["leading"]) => side.length > 0,
      armed: (side: ReturnType<typeof rowActions>["leading"]) => edgeArms(side),
      leaving: (side: ReturnType<typeof rowActions>["leading"]) =>
        edgeArms(side) && side[0]?.commit === "remove",
    };
    const unreachable = SPECIMENS.flatMap((s) => {
      if (s.id !== "row") return [];
      const state = s.state;
      if (state !== "open" && state !== "armed" && state !== "leaving") return [];
      const test = reaches[state];
      const sides = rowActions(SAMPLE_REGISTRY, s.props.kind);
      return test(sides.leading) || test(sides.trailing) ? [] : [s.name];
    });
    expect(unreachable).toEqual([]);
    expect(SPECIMENS.some((s) => s.name === "row/item:leaving")).toBe(true);
    expect(forbiddenPairs("row").toSorted()).toEqual(
      ["draft:armed", "draft:leaving", "plain:armed", "plain:leaving", "plain:open"].toSorted(),
    );
  });
});
