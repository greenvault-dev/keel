// What has become of a result in the chat, read from the document.
import {
  changeGroups,
  type DocumentOutput,
  type DocumentState,
  detachedComments,
  isOpen,
  placeCount,
} from "@keel-kit/documents";

/** A whole version of the report, as it was saved or as a task left it. It is read as it was. */
export type KeptOutput = Extract<DocumentOutput, { kind: "saved" | "result" }>;
/** An edit or suggestions. What they changed is in the draft. */
export type ChangeOutput = Exclude<DocumentOutput, KeptOutput>;
export const isKept = (output: DocumentOutput): output is KeptOutput =>
  output.kind === "saved" || output.kind === "result";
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
function standingOf(
  state: DocumentState,
  edits: readonly Change[],
  suggestions: readonly Change[],
): Standing {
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
/** What has become of a result since it was written. */
export function standing(state: DocumentState, output: ChangeOutput): Standing {
  const all = changeGroups(state);
  const named = (list: readonly { id: string }[]) =>
    list.flatMap(({ id }) => all.find((group) => group.id === id) ?? []);
  if (output.kind === "edited")
    return standingOf(state, named(output.applied), named(output.suggested));
  const own = state.changes.find((change) => change.id === output.changeId)?.groups ?? [];
  return standingOf(state, [], own);
}
const inDraft = (group: Change) => group.status === "accepted" || group.direct === true;
/** What has become of everything that one conversation changed in a report, in all of its turns. */
export function standingOfTask(state: DocumentState, sessionKey: string): Standing {
  const own = state.changes.flatMap((change) =>
    change.origin?.sessionKey === sessionKey ? change.groups : [],
  );
  return standingOf(
    state,
    own.filter(inDraft),
    own.filter((group) => !inDraft(group)),
  );
}
