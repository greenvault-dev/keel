// What has become of a result in the chat, read from the document.
import {
  changeGroups,
  type DocumentOutput,
  type DocumentState,
  detachedComments,
  isOpen,
  placeCount,
} from "@keel-kit/documents";

type Change = ReturnType<typeof changeGroups>[number];
export interface Standing {
  /** The changes of an edit that the draft still holds. */
  applied: readonly string[];
  /** In how many places. None when their text is gone. */
  places: number;
  /** The changes of an edit that were undone, once the draft holds none of them. */
  undone: readonly string[];
  /** The comments that lost their place to the edit and have none since. */
  comments: readonly string[];
  /** The suggestions that wait for a decision. */
  open: readonly string[];
  /** Whether there are suggestions at all. */
  suggested: boolean;
}

const idsOf = (list: readonly Change[]) => list.map((group) => group.id);
/** What has become of a result since it was written. */
export function standing(state: DocumentState, output: DocumentOutput): Standing {
  const { kind } = output;
  const all = changeGroups(state);
  const named = (list: readonly { id: string }[]) =>
    list.flatMap(({ id }) => all.find((group) => group.id === id) ?? []);
  const edits = kind === "edited" ? named(output.applied) : [];
  const own = state.changes.find((change) => change.id === output.changeId)?.groups ?? [];
  const suggestions = kind === "edited" ? named(output.suggested) : own;
  const applied = edits.filter((group) => group.status === "accepted");
  return {
    applied: idsOf(applied),
    places: applied.reduce((n, group) => n + placeCount(state, group), 0),
    undone: applied.length ? [] : idsOf(edits.filter((group) => group.status === "undone")),
    comments: detachedComments(state, idsOf(edits)),
    open: idsOf(suggestions.filter((group) => isOpen(state, group))),
    suggested: suggestions.length > 0,
  };
}
