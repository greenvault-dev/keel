// The assistant's look at what it can judge. The server and the page both take it with each write, so they agree.
import {
  applyDocument,
  claimPlaces,
  conflicts,
  type DocumentState,
  operationFor,
} from "@keel-kit/documents";
import { holds } from "./figures.ts";

/** The draft with a yes to every place that was written for other numbers and still says what the table gives. It is
 * a part of the write that changed the numbers, so nobody is asked about a place that is right. */
export function looked(state: DocumentState): DocumentState {
  const open = claimPlaces(state, conflicts(state)).filter((place) => holds(state.draft, place));
  if (!open.length) return state;
  const command = {
    kind: "confirm",
    groupIds: open.flatMap((place) => place.groupIds),
    readings: open.flatMap((place) => place.readings),
  } as const;
  const answered = applyDocument(state, operationFor(state, "look", command));
  return answered.ok ? { ...answered.value, generation: state.generation } : state;
}
