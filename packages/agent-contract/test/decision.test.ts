import { describe, expect, it } from "vitest";
import {
  type AgentRequest,
  checkDecision,
  type Decision,
  type DecisionFailure,
  DecisionFailures,
  joinAnswer,
} from "../src/index.ts";

const permission: AgentRequest = {
  requestKey: "r1",
  kind: "permission",
  itemId: "tool-1",
  tool: { name: "shell", family: "shell", input: { command: "ls" } },
  risk: "guarded",
  offered: ["allow_once", "deny"],
};
const question: AgentRequest = {
  requestKey: "r2",
  kind: "question",
  offered: ["cancel"],
  questions: [
    {
      id: "0",
      prompt: "Which colour?",
      multiSelect: false,
      allowOther: true,
      options: [{ label: "Red" }, { label: "Blue" }],
    },
    {
      id: "1",
      prompt: "Which sizes?",
      multiSelect: true,
      allowOther: false,
      options: [{ label: "S" }, { label: "M" }, { label: "L" }],
    },
  ],
};
const form: AgentRequest = { requestKey: "r3", kind: "form", offered: ["cancel"], schema: {} };

const answer = (answers: Record<string, { selected: string[]; other?: string }>): Decision => ({
  kind: "answer",
  answers,
});
const good = { "0": { selected: ["Red"] }, "1": { selected: ["S", "L"] } };

describe("checkDecision accepts", () => {
  it.each<[string, AgentRequest, Decision]>([
    ["an offered allow once", permission, { kind: "allow", scope: "once" }],
    [
      "an allow with a changed input",
      permission,
      { kind: "allow", scope: "once", updatedInput: {} },
    ],
    ["an offered deny", permission, { kind: "deny", message: "no" }],
    ["an offered cancel of a question", question, { kind: "cancel" }],
    ["a full answer", question, answer(good)],
    [
      "own words alone on a single select",
      question,
      answer({ ...good, "0": { selected: [], other: "Green" } }),
    ],
    [
      "blank own words beside a label",
      question,
      answer({ ...good, "1": { selected: ["M"], other: "  " } }),
    ],
    ["a form submit", form, { kind: "submit", content: { name: "x" } }],
  ])("%s", (_name, req, d) => {
    const r = checkDecision(req, d);
    expect(r.ok).toBe(true);
  });
});

describe("checkDecision refuses", () => {
  it.each<[string, AgentRequest, unknown, DecisionFailure["kind"]]>([
    [
      "an allow for the session that was not offered",
      permission,
      { kind: "allow", scope: "session" },
      "not_offered",
    ],
    ["a cancel that was not offered", permission, { kind: "cancel" }, "not_offered"],
    ["a deny that was not offered", question, { kind: "deny", message: "no" }, "not_offered"],
    ["an allow of a question", question, { kind: "allow", scope: "once" }, "wrong_kind"],
    ["an answer to a permission", permission, answer(good), "wrong_kind"],
    ["a submit to a permission", permission, { kind: "submit", content: {} }, "wrong_kind"],
    ["something that is no decision", permission, { kind: "maybe" }, "wrong_kind"],
    ["null", permission, null, "wrong_kind"],
    [
      "an empty answer to a question request with no questions",
      { requestKey: "r4", kind: "question", offered: ["cancel"] },
      { kind: "answer", answers: {} },
      "unknown_option",
    ],
    [
      "an answer to a request whose question ids repeat",
      {
        ...question,
        questions: (question.questions ?? []).map((q) => ({ ...q, id: "0" })),
      },
      { kind: "answer", answers: { "0": { selected: ["Red"] } } },
      "unknown_option",
    ],
    [
      "an unknown label",
      question,
      answer({ ...good, "0": { selected: ["Pink"] } }),
      "unknown_option",
    ],
    ["a missing question", question, answer({ "0": { selected: ["Red"] } }), "unknown_option"],
    [
      "an unknown question id",
      question,
      answer({ ...good, "9": { selected: [] } }),
      "unknown_option",
    ],
    ["an empty answer", question, answer({ ...good, "1": { selected: [] } }), "unknown_option"],
    [
      "two labels on a single select",
      question,
      answer({ ...good, "0": { selected: ["Red", "Blue"] } }),
      "unknown_option",
    ],
    [
      "a label and own words on a single select",
      question,
      answer({ ...good, "0": { selected: ["Red"], other: "x" } }),
      "unknown_option",
    ],
    [
      "a repeated label",
      question,
      answer({ ...good, "1": { selected: ["S", "S"] } }),
      "unknown_option",
    ],
    [
      "own words without allowOther",
      question,
      answer({ ...good, "1": { selected: ["S"], other: "XL" } }),
      "other_not_allowed",
    ],
    [
      "a prototype key as question id",
      question,
      answer({ ...good, constructor: { selected: [] } }),
      "unknown_option",
    ],
  ])("%s", (_name, req, d, kind) => {
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- hostile input on purpose
    const r = checkDecision(req, d as Decision);
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.error.kind).toBe(kind);
      expect(DecisionFailures.is(r.error)).toBe(true);
    }
  });

  it("names the question in the message", () => {
    const r = checkDecision(question, answer({ ...good, "1": { selected: ["XL"] } }));
    expect(!r.ok && r.error.message).toContain("question 1");
  });

  it("names the decision kind with its article", () => {
    const allow = checkDecision(question, { kind: "allow", scope: "once" });
    expect(!allow.ok && allow.error.message).toBe(
      "an allow decision cannot close a question request",
    );
    const submit = checkDecision(permission, { kind: "submit", content: {} });
    expect(!submit.ok && submit.error.message).toBe(
      "a submit decision cannot close a permission request",
    );
  });
});

describe("joinAnswer", () => {
  it.each<[readonly string[], string | undefined, string]>([
    [["A", "B"], "own words", "A, B, own words"],
    [["A"], undefined, "A"],
    [[], "only words", "only words"],
    [["A"], "   ", "A"],
    [[], undefined, ""],
  ])("%j + %j -> %j", (selected, other, text) => {
    expect(joinAnswer(selected, other)).toBe(text);
  });
});
