import { expect, it } from "vitest";
import {
  claimValues,
  conflicts,
  type DocumentCommand,
  draftRevision,
  proposeEdit,
  type Report,
} from "../src/index.ts";
import { apply, step as next, paragraph, seed } from "./report.ts";

function report(count: string, claim: string): Report {
  return { blocks: [paragraph(count, "count"), paragraph(claim, "claim")] };
}

it("requires a complete matching pair and never clears conflicts on an older revision", () => {
  const initial = report("10", "Ten delivered");
  let state = seed(initial);
  const step = (command: DocumentCommand) => {
    state = next(state, command);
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
  // What stands there now, because that is what the author looks at.
  expect(claimValues(state, count.id)).toEqual(["10"]);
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

it("leaves a statement to the author who wrote it anew", () => {
  let state = seed(report("170", "Keep 60 units back."));
  const step = (command: DocumentCommand) => {
    state = next(state, command);
  };
  const edit = (count: string, claim: string) =>
    step({ kind: "edit", report: report(count, claim) });
  const change = proposeEdit(state, "p", "Correct", report("125", "Keep 60 units back."));
  const claim = proposeEdit(state, "q", "Adjust", report("170", "Keep 105 units back.")).groups[0];
  const count = change.groups[0];
  if (!claim || !count) throw new Error("Missing change");
  change.groups.push({ ...claim, dependsOn: [count.id] });
  step({ kind: "apply", change });
  expect(conflicts(state)).toEqual([]);
  // The words of the change or the ones before it, also inside a longer sentence, still rest on the count.
  for (const [value, text] of [
    ["130", "Keep 105 units back."],
    ["130", "Please keep 105 units back."],
    ["125", "Keep 60 units back."],
  ] as const) {
    edit(value, text);
    expect(conflicts(state)).toEqual([claim.id]);
  }
  for (const text of ["Keep 80 units back.", "Keep 1050 units back.", ""]) {
    edit("125", text);
    expect(conflicts(state)).toEqual([]);
  }
  edit("125", "Keep 80 units back.");
  step({ kind: "save", revisionId: "own" });
  step({ kind: "approve", revisionId: "own", copyId: "copy" });
});

it("holds a statement against the last change that wrote it", () => {
  let state = seed(report("440", "Gold led with 170."));
  const step = (command: DocumentCommand) => {
    state = next(state, command);
  };
  const correct = (id: string, count: string, claim: string) => {
    const now = (at: number) =>
      state.draft.blocks.map((b) => ("text" in b ? b.text : ""))[at] ?? "";
    const change = proposeEdit(state, id, "Correct", report(count, now(1)));
    const second = proposeEdit(state, id + "-claim", "Adjust", report(now(0), claim)).groups[0];
    const first = change.groups[0];
    if (!second || !first) throw new Error("Missing change");
    change.groups.push({ ...second, dependsOn: [first.id] });
    step({ kind: "apply", change });
    return second.id;
  };
  correct("a", "445", "Blue led with 165.");
  correct("b", "555", "Red led with 230.");
  // The same words as before, and no saved revision ever held them.
  const last = correct("c", "445", "Blue led with 165.");
  expect(conflicts(state)).toEqual([]);
  step({ kind: "save", revisionId: "again" });
  step({ kind: "approve", revisionId: "again", copyId: "copy" });
  step({ kind: "edit", report: report("500", "Blue led with 165.") });
  expect(conflicts(state)).toEqual([last]);
});

it("takes the author's word that a statement fits, until it or its numbers read otherwise", () => {
  const started = "We met. Blue led with 180. Thanks.";
  let state = seed(report("180", "We met. Red led. Thanks."));
  const step = (command: DocumentCommand) => {
    state = next(state, command);
  };
  const edit = (count: string, claim: string) =>
    step({ kind: "edit", report: report(count, claim) });
  const change = proposeEdit(state, "p", "Correct", report("181", "We met. Red led. Thanks."));
  const claim = proposeEdit(state, "q", "Adjust", report("180", started)).groups[0];
  const count = change.groups[0];
  if (!claim || !count) throw new Error("Missing change");
  change.groups.push({ ...claim, dependsOn: [count.id] });
  step({ kind: "apply", change });
  edit("190", started);
  step({ kind: "save", revisionId: "open" });
  expect(conflicts(state)).toEqual([claim.id]);
  expect(claimValues(state, claim.id)).toEqual(["Blue led with 180."]);
  expect(apply(state, { kind: "confirm", groupIds: ["unknown"] }).ok).toBe(false);

  step({ kind: "confirm", groupIds: [claim.id] });
  expect(conflicts(state)).toEqual([]);
  // The saved revision still has the open question, so the draft needs one of its own.
  expect(draftRevision(state)).toBeUndefined();
  expect(apply(state, { kind: "approve", revisionId: "open", copyId: "copy" }).ok).toBe(false);
  step({ kind: "save", revisionId: "settled" });
  expect(draftRevision(state)?.id).toBe("settled");
  step({ kind: "approve", revisionId: "settled", copyId: "copy" });

  edit("190", "We met again. Blue led with 180. Thanks.");
  expect(conflicts(state)).toEqual([]);
  edit("190", "We met. So Blue led with 180. Thanks.");
  expect(conflicts(state)).toEqual([claim.id]);
  edit("200", started);
  expect(conflicts(state)).toEqual([claim.id]);
  step({ kind: "restore", revisionId: "settled", replaceDraft: true, recoveryRevisionId: "kept" });
  expect(conflicts(state)).toEqual([]);
});
