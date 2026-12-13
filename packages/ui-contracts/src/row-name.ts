// A row's accessible name: its title, its state's word and its facts, in reading order. Both renderers name a
// row with it, so a screen reader hears the same row on the web and on a phone.

import type { DataLabel, Formatter, Label, TimeStyle } from "@keel-kit/copy";
import type { RowFact, RowLead, RowTrail } from "./props.ts";
import type { IconOf, StateEntry, StateRef, UiRegistry } from "./registry.ts";

/**
 * The accessible name of a row: the title, then the state's word, then each fact, each worded by `text` and
 * joined as the Formatter's locale writes a list. Empty parts are left out.
 */
export function rowAccessibleName(
  text: (l: Label) => string,
  f: Formatter,
  title: Label,
  state?: StateEntry,
  facts?: readonly Label[],
): string {
  const parts = [title, ...(state === undefined ? [] : [state.word]), ...(facts ?? [])]
    .map((l) => text(l).trim())
    .filter((part) => part !== "");
  return f.list(parts);
}

/**
 * The state entry a StateRef names, or undefined when the registry has no such state. Only the registry's own
 * keys count, so a domain or value from data that names an inherited property ("toString") is no state.
 */
export function stateEntry<R extends UiRegistry>(
  r: R,
  ref: StateRef<R>,
): StateEntry<IconOf<R>> | undefined {
  const states: Readonly<Record<string, Readonly<Record<string, StateEntry<IconOf<R>>>>>> =
    r.states;
  const domain = Object.hasOwn(states, ref.domain) ? states[ref.domain] : undefined;
  return domain !== undefined && Object.hasOwn(domain, ref.value) ? domain[ref.value] : undefined;
}

/** The slots of a row that carry its name's state and facts. */
export interface RowNameSlots<R extends UiRegistry> {
  readonly lead?: RowLead<R>;
  readonly facts?: readonly RowFact<R>[];
  readonly trail?: RowTrail<R>;
}

/**
 * The state and fact labels rowAccessibleName reads, from a row's slots: the state is the lead's status, else
 * the trail's; a time is worded through the Formatter in `timeStyle` (default "relative"), a count by its own
 * label, and a status fact is its state's word. A trail fact follows the meta line's facts. A fact that cannot
 * be worded (an unknown state, a time that is not finite) is left out rather than failing the row.
 */
export function rowNameParts<R extends UiRegistry>(
  f: Formatter,
  r: R,
  row: RowNameSlots<R>,
  timeStyle: TimeStyle = "relative",
): { readonly state?: StateEntry<IconOf<R>>; readonly facts: readonly Label[] } {
  const leadState = row.lead?.type === "status" ? row.lead.state : undefined;
  const trailState = row.trail?.type === "status" ? row.trail.state : undefined;
  const ref = leadState ?? trailState;
  const state = ref === undefined ? undefined : stateEntry(r, ref);
  const word = (fact: RowFact<R>): Label | undefined => {
    switch (fact.type) {
      case "text":
        return fact.text;
      case "code":
        return fact.code;
      case "time":
        return Number.isFinite(fact.at)
          ? ({ data: f.time(new Date(fact.at), timeStyle) } satisfies DataLabel)
          : undefined;
      case "count":
        return fact.label(fact.count);
      case "status":
        return stateEntry(r, fact.state)?.word;
      default:
        return undefined;
    }
  };
  const all = [...(row.facts ?? []), ...(row.trail?.type === "fact" ? [row.trail.fact] : [])];
  const facts = all.map(word).filter((l): l is Label => l !== undefined);
  return state === undefined ? { facts } : { state, facts };
}
