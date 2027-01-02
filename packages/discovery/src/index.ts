import { data } from "#reference";
import { createSearch } from "./search.ts";
import type { Reference, SearchHit } from "./types.ts";

export * from "./types.ts";

export const reference: Reference = data;

const find = createSearch(reference);

/** The packages, components and examples about a question, best first. Empty when Keel has nothing for it. */
export function search(query: string): readonly SearchHit[] {
  return find(query);
}
