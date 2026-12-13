// A row's accessible name: its title, its state's word and its facts, in reading order. Both renderers name a
// row with it, so a screen reader hears the same row on the web and on a phone.

import type { DataLabel, Formatter, Label, TimeStyle } from "@keel-kit/copy";
import { InvariantError } from "@keel-kit/result/invariant";
import type { RowFact, RowLead, RowTrail } from "./props.ts";
import type { IconOf, StateEntry, StateRef, UiRegistry } from "./registry.ts";

/**
 * The accessible name of a row: the title, then the state's word, then each fact, each worded by `text` and
 * joined as the Formatter's locale writes a list of facts (its "unit" list). Some locales join that list with
 * no word ("Groceries, Syncing, 3 items" in English) and others put one before the last part ("... und ..." in
 * German): the locale decides, as copy's `list` documents. Empty parts are left out.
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
  return f.list(parts, "unit");
}

/**
 * The state entry a StateRef names, or undefined when the registry has no such state. Only the registry's own
 * keys count, so a domain or value from data that names an inherited property ("toString") is no state. A ref
 * that is not an object with a string domain and value is a bug in the caller and throws InvariantError.
 */
export function stateEntry<R extends UiRegistry>(
  r: R,
  ref: StateRef<R>,
): StateEntry<IconOf<R>> | undefined {
  const domainOf: unknown =
    typeof ref === "object" && ref !== null ? Reflect.get(ref, "domain") : undefined;
  const valueOf: unknown =
    typeof ref === "object" && ref !== null ? Reflect.get(ref, "value") : undefined;
  if (typeof domainOf !== "string" || typeof valueOf !== "string")
    throw new InvariantError(
      `stateEntry: ${JSON.stringify(ref)} is not a state reference { domain, value }`,
    );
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
 * be worded is left out rather than failing the row: an unknown state, or a time or count that is not a finite
 * number (a missing value, NaN, or an ISO string from JSON: parse it to epoch ms first).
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
        return typeof fact.at === "number" && Number.isFinite(fact.at)
          ? ({ data: f.time(new Date(fact.at), timeStyle) } satisfies DataLabel)
          : undefined;
      case "count":
        return typeof fact.count === "number" && Number.isFinite(fact.count)
          ? fact.label(fact.count)
          : undefined;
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
