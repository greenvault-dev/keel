import {
  claimPlaces,
  type DocumentState,
  type DocumentVersion,
  findGroup,
  type TextRange,
} from "@keel-kit/documents";

export interface Claim {
  readonly text: string;
  readonly sources: readonly string[];
  /** Its places in the text. */
  readonly ranges: readonly TextRange[];
  /** The changes that are about it. */
  readonly ids: readonly string[];
  /** What was read here. It differs once other numbers stand behind it. */
  readonly readings: readonly string[];
}
/** The sentences and cells of these changes as they stand in a version, because that is the one to look at. */
export function claimsOf(
  state: DocumentState,
  { saved }: Pick<DocumentVersion, "saved">,
  ids: readonly string[],
): Claim[] {
  const claims = claimPlaces(state, ids, saved?.id).map(
    ({ ranges, text, groupIds, readings, sources = [] }): Claim => ({
      text,
      sources,
      ranges,
      ids: groupIds,
      readings,
    }),
  );
  // One that left nothing to read goes by its title.
  const bare = ids.filter((id) => !claims.some((claim) => claim.ids.includes(id)));
  return [
    ...claims,
    ...bare.map((id): Claim => {
      const text = findGroup(state, id)?.title ?? "";
      return { text, sources: [], ranges: [], ids: [id], readings: [id] };
    }),
  ];
}
/** What `confirm` takes to settle these claims and nothing else. One without a place is settled with its change. */
export function answerTo(claims: readonly Claim[]): [ids: string[], readings?: string[]] {
  const ids = claims.flatMap((claim) => claim.ids);
  const bare = claims.some((claim) => !claim.ranges.length);
  return bare ? [ids] : [ids, claims.flatMap(({ readings }) => readings)];
}
/** Claims that share a reading describe one question, even across several changes. */
export function questionsOf(claims: readonly Claim[]): (readonly [Claim, ...Claim[]])[] {
  const questions: [Claim, ...Claim[]][] = [];
  for (const claim of claims) {
    const same = questions.filter((q) =>
      q.some(({ readings }) => readings.some((read) => claim.readings.includes(read))),
    );
    const [first, ...rest] = same;
    if (!first) questions.push([claim]);
    else {
      first.push(...rest.flat(), claim);
      for (const other of rest) questions.splice(questions.indexOf(other), 1);
    }
  }
  return questions;
}
