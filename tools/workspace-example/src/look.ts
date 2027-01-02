// Both sides of a checkpoint agree about which statements can already be checked.
import {
  applyDocument,
  claimPlaces,
  conflicts,
  contentAt,
  type DocumentCommand,
  type DocumentState,
  operationFor,
} from "@keel-kit/documents";
import { holds } from "./figures.ts";

/** Check only what the example can calculate. During typing a correct number can be a prefix of a wrong one. */
export function automaticAnswer(
  state: DocumentState,
  check: { before: DocumentState; typing: boolean; reviewed?: boolean } | string,
) {
  const prior =
    typeof check === "string" || check.reviewed
      ? []
      : claimPlaces(check.before, conflicts(check.before));
  const open = claimPlaces(state, conflicts(state)).filter((place) => {
    if (!holds(state.draft, place)) return false;
    if (typeof check === "string") return place.ranges.some((r) => r.id === check);
    return (
      !prior.some((p) => p.readings.some((key) => place.readings.includes(key))) &&
      (!check.typing ||
        place.ranges.every(
          ({ id }) => contentAt(check.before.draft, id)?.text === contentAt(state.draft, id)?.text,
        ))
    );
  });
  if (!open.length) return undefined;
  return {
    kind: "confirm",
    by: "assistant",
    groupIds: open.flatMap((place) => place.groupIds),
    readings: open.flatMap((place) => place.readings),
  } as const;
}

/** Check unchanged statements with the write that changed their basis. A separate write between keystrokes would
 * invalidate the next checkpoint. Edited statements wait for the author to leave the paragraph. */
export function looked(
  state: DocumentState,
  before: DocumentState,
  command: DocumentCommand,
): DocumentState {
  if (command.kind !== "edit" && command.kind !== "apply" && command.kind !== "accept")
    return state;
  const answer = automaticAnswer(state, { before, typing: command.kind === "edit" });
  if (!answer) return state;
  const answered = applyDocument(state, operationFor(state, "look", answer));
  return answered.ok ? { ...answered.value, generation: state.generation } : state;
}
