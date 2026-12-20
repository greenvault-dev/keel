import { expect, it } from "vitest";
import {
  applyDocument,
  claimValues,
  conflicts,
  createDocument,
  type DocumentCommand,
  operationFor,
  proposeEdit,
  type Report,
} from "../src/index.ts";

function report(count: string, claim: string): Report {
  return {
    blocks: [
      { id: "count", kind: "paragraph", marks: [], text: count },
      { id: "claim", kind: "paragraph", marks: [], text: claim },
    ],
  };
}

it("requires a complete matching pair and never clears conflicts on an older revision", () => {
  const initial = report("10", "Ten delivered");
  let state = createDocument({
    id: "order",
    author: "author",
    revisionId: "first",
    report: initial,
    title: "Shipping",
  });
  const step = (command: DocumentCommand) => {
    const result = applyDocument(state, operationFor(state, String(state.generation), command));
    if (!result.ok) throw new Error(result.error.message);
    state = result.value;
  };
  const proposal = proposeEdit(state, "p", "Correct quantity", report("20", "Ten delivered"));
  const claim = proposeEdit(state, "q", "Update summary", report("10", "Twenty delivered"))
    .groups[0];
  const count = proposal.groups[0];
  if (!claim || !count) throw new Error("Missing change");
  proposal.groups.push({ ...claim, dependsOn: [count.id] });
  step({ kind: "propose", change: proposal });
  step({ kind: "accept", groupId: count.id });
  step({ kind: "accept", groupId: claim.id });
  step({ kind: "undo", groupId: count.id });
  expect(conflicts(state)).toEqual([claim.id]);
  expect(claimValues(state, claim.id)).toEqual(["Twenty delivered"]);
  expect(claimValues(state, count.id)).toEqual(["20"]);
  step({ kind: "save", revisionId: "blocked" });
  step({ kind: "edit", report: report("10", "Ten delivered yesterday") });
  expect(conflicts(state)).toEqual([claim.id]);
  step({ kind: "edit", report: initial });
  expect(conflicts(state)).toEqual([]);
  step({ kind: "save", revisionId: "fixed" });
  step({ kind: "approve", revisionId: "fixed", copyId: "copy" });
  expect(state.revisions.find((r) => r.id === "blocked")?.conflicts).toEqual([claim.id]);
  step({ kind: "retarget", groupId: count.id, edits: count.edits });
  step({ kind: "accept", groupId: count.id });
  expect(conflicts(state)).toEqual([claim.id]);
  step({ kind: "edit", report: report("20", "Twenty delivered") });
  expect(conflicts(state)).toEqual([]);
  step({ kind: "edit", report: report("21", "Twenty delivered") });
  expect(conflicts(state)).toEqual([claim.id]);
});
