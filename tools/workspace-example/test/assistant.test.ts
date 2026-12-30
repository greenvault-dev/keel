import type { ScriptedStep, ScriptedTurn } from "@keel-kit/agent-contract/testing/messages-client";
import { applyDocument, contentAt, operationFor, type Report } from "@keel-kit/documents";
import { expect, it } from "vitest";
import { suggestedAsk } from "../src/asks.ts";
import { assistant, changeSet } from "../src/assistant.ts";
import {
  type Facts,
  inLine,
  type Named,
  sheetOf,
  statements,
  wholeNumber,
  work,
} from "../src/figures.ts";
import { fixtures, newTask } from "../src/fixture.ts";
import { addressed, nameOf } from "../src/people.ts";
import { figuresIn, languageOf, requestOf } from "../src/request.ts";
import { ChangesSchema } from "../src/tools.ts";

function example(place: number, words: Readonly<Record<string, string>> = {}): Report {
  const report = structuredClone(fixtures()[place]?.state.draft);
  if (!report) throw Error("Missing report");
  for (const [id, text] of Object.entries(words)) {
    const leaf = contentAt(report, id);
    if (!leaf) throw Error("Missing place " + id);
    leaf.text = text;
  }
  return report;
}
/** What each place reads after the correction. */
function corrected(report: Report, named: Named = new Map()) {
  const sheet = sheetOf(report);
  if (!sheet) throw Error("Missing table");
  const now = work(sheet, named);
  if ("bad" in now) return { bad: now.bad.name };
  return Object.fromEntries(
    inLine(report, sheet, named, now).flatMap(({ edits }) => edits.map((e) => [e.place, e.after])),
  );
}

it.each([
  ["Blue made 165, not 150. Please correct it.", { Blue: 165 }],
  ["Gold is 160", { Gold: 160 }],
  ["Red 130 units", { Red: 130 }],
  ["Set Blue to 165 and Red from 120 to 1,300", { Blue: 165, Red: 1300 }],
  ["165 units for Blue", { Blue: 165 }],
  ["Blue is wrong. It made 165.", { Blue: 165 }],
  ["The shift produced 395 units, not 440.", { Produced: 395 }],
  ["Green made 140", { Green: 140 }],
  ["Blau hat 165, nicht 150. Bitte korrigiere das.", { Blue: 165 }],
  ["Ändere Gold von 170 auf 160, Rot auf 1.300", { Gold: 160, Red: 1300 }],
  ["Red 90, Blue 110, Gold 130, plan 400", { Red: 90, Blue: 110, Gold: 130, Planned: 400 }],
  ["Rot 90, Blau 110, Gold 130, Plan von 400", { Red: 90, Blue: 110, Gold: 130, Planned: 400 }],
])("reads the figures of “%s”", (text, named) => {
  const { unclear, loose, ...figures } = figuresIn(text);
  expect(Object.fromEntries(figures.named)).toEqual(named);
  expect({ unclear, loose }).toEqual({ unclear: [], loose: false });
});

it.each([
  "Blue made many units",
  "Blue made 12.5",
  "Blue made 15 more",
  "Blue made 165 or 175",
  "Blau hat 20 mehr",
])("does not guess the figure of “%s”", (text) => {
  const { named, unclear } = figuresIn(text);
  expect([named.size, unclear]).toEqual([0, ["Blue"]]);
});

it.each([
  ["Correct the report", { kind: "correct", suggest: false }],
  ["Suggest the changes instead", { kind: "correct", suggest: true }],
  ["Suggest Gold 160", { kind: "correct", suggest: true }],
  ["Correct Gold to 160 and send it to Mira", { kind: "correct", send: true }],
  ["Correct the title", { kind: "unknown" }],
  ["Write a first draft", { kind: "draft" }],
  ["Write a first draft about the storm on line 3", { kind: "draft", beyond: "work" }],
  ["Green was 99, not 95. And please put the pump first.", { kind: "correct", beyond: "work" }],
  ["Put my pump sentence after the Blue sentence", { kind: "unknown" }],
  ["Make it shorter and add a row for Green with 30 units", { kind: "unknown" }],
  ["Add a note: gold was 125 twice", { kind: "note", text: "Gold was 125 twice." }],
  ["Add a source note", { kind: "note", source: true }],
  ["Add a source note: counter of line 3", { source: true, text: "Counter of line 3." }],
  ["Does everything still add up?", { kind: "ask", topic: "check" }],
  ["Should I change Red to 125?", { kind: "ask", name: "Red" }],
  ["Can you change Red to 125?", { kind: "correct" }],
  ["Send the report to Mara at the harbour.", { kind: "send", to: "Mara at the harbour" }],
  ["Send the corrected report to the shift lead", { kind: "send", to: "the shift lead" }],
  ["Send it", { kind: "send", to: undefined }],
  ["Sende die freigegebene Version an Mira", { kind: "send", to: "Mira", revision: "approved" }],
  ["Please don’t send anything yet", { kind: "unknown" }],
  ["Which revision did Mira get?", { kind: "sent" }],
  ["Did Blue make 165?", { kind: "ask", name: "Blue" }],
  ["Korrigiere den Bericht", { kind: "correct", suggest: false }],
  ["Schlage die Änderungen vor", { kind: "correct", suggest: true }],
  ["Schlage Gold 160 vor", { kind: "correct", suggest: true }],
  ["Schreibe einen ersten Entwurf", { kind: "draft" }],
  ["Füge eine Quellenangabe hinzu.", { kind: "note", source: true }],
  [
    "Bitte ergänze eine Quellenangabe: Zähler der Linie 3",
    { kind: "note", source: true, text: "Zähler der Linie 3." },
  ],
  ["Stimmt noch alles?", { kind: "ask", topic: "check" }],
  ["Sende ihn an Mira", { kind: "send", to: "Mira" }],
  ["Welche Version hat Mira bekommen?", { kind: "sent" }],
  ["Wer liegt vorn?", { kind: "ask", topic: "leader" }],
])("understands “%s”", (text, request) => {
  expect(requestOf(text)).toMatchObject(request);
});

it("takes a bare answer to its own question", () => {
  expect(requestOf("Mira", "recipient")).toMatchObject({ kind: "send", to: "Mira" });
  for (const text of ["Dann an Mira.", "to Mira then", "Then to Mira, please."])
    expect(requestOf(text, "recipient")).toMatchObject({ kind: "send", to: "Mira" });
  expect(requestOf("Mira")).toEqual({ kind: "unknown" });
  expect(requestOf("Ja, bitte", "draft")).toEqual({ kind: "draft" });
  expect(requestOf("Counter of line 3", "source")).toMatchObject({ text: "Counter of line 3." });
  expect(requestOf("Change Red to 125", "source")).toMatchObject({ kind: "correct" });
});

it("takes the answer whether to correct a report before it is sent", () => {
  for (const text of ["Send it as it is", "Sende ihn so", "No, send it as it is.", "So wie er ist"])
    expect(requestOf(text, "unfit")).toMatchObject({ kind: "send", asIs: true });
  for (const text of ["Correct it first", "Ja, bitte", "Korrigiere ihn zuerst"])
    expect(requestOf(text, "unfit")).toMatchObject({ kind: "correct", send: true });
  expect(requestOf("Nein", "unfit")).toEqual({ kind: "no" });
  expect(requestOf("Send it to Mira as it is")).toMatchObject({ to: "Mira", asIs: true });
  expect(requestOf("So send it to Mira")).not.toHaveProperty("asIs");
});

/** One message to the assistant, with its tools at work on this state. */
function talk(prompt: string, { state } = newTask("New task", "new"), refuse = false) {
  const results: ScriptedTurn["results"][number][] = [];
  const answer = (value: unknown) => results.push({ text: JSON.stringify(value), failed: false });
  let now = state;
  for (;;) {
    const request: ScriptedTurn["request"] = {
      model: "script",
      system: "",
      messages: [],
      tools: [],
      maxTokens: 1000,
    };
    const { call, say = "" }: ScriptedStep = assistant({ prompt, results, request });
    if (!call) return { say, report: now.draft, changed: now !== state };
    if (call.tool === "read_report") {
      answer({ title: now.title, report: now.draft, newest: 1 });
      continue;
    }
    if (refuse) {
      results.push({ text: "Not allowed.", failed: true });
      continue;
    }
    const { changes } = ChangesSchema.parse(call.input);
    const titles = changes.map(({ title }) => title);
    if (call.tool === "suggest_changes") {
      answer({ applied: [], suggested: titles, report: now.draft });
      continue;
    }
    const change = changeSet(now, "change", changes);
    if (!change) throw Error("Missing change");
    const next = applyDocument(now, operationFor(now, "apply", { kind: "apply", change }));
    if (!next.ok) throw next.error;
    now = next.value;
    answer({ applied: titles, suggested: [], report: now.draft });
  }
}
const wordsOf = (report: Report) =>
  report.blocks.map((block) =>
    block.kind === "table"
      ? block.rows.map((row) => row.cells.map((c) => c.text).join(" ")).join(", ")
      : block.text,
  );

it.each([
  "Write a first draft for the night shift: Red 90, Blue 110, Gold 130, plan 400",
  "Schreibe einen ersten Entwurf: Rot 90, Blau 110, Gold 130, Plan 400",
])("drafts every figure of “%s”", (prompt) => {
  const { report, say } = talk(prompt);
  expect(wordsOf(report)).toEqual([
    "Shift summary",
    "Gold led the shift with 130 units.",
    "Team Units, Red 90, Blue 110, Gold 130, Total 330, Planned 400",
    "Keep 70 units of capacity in reserve.",
  ]);
  expect(say).toContain("330");
  const task = newTask("New task", "new");
  const drafted = { ...task, state: { ...task.state, draft: report } };
  const later = talk("Change the plan to 380", drafted);
  expect(wordsOf(later.report).at(-1)).toBe("Keep 50 units of capacity in reserve.");
});

it("never substitutes a draft for a missing approval", () => {
  expect(talk("Send the approved revision to Mira").say).toBe(
    "This report has no approved revision. Nothing was sent.",
  );
});

it("answers a question beside a request, also when the request is refused", () => {
  const [audit] = fixtures();
  const both = "How far are we below plan? And change Red to 125.";
  const done = talk(both, audit);
  expect(done.changed).toBe(true);
  expect(done.say).toContain("55 units of the plan of 500 are left.");
  const kept = talk(both, audit, true);
  expect(kept.changed).toBe(false);
  expect(kept.say).toBe("The report stays as it is. 60 units of the plan of 500 are left.");
  expect(talk("Wie weit sind wir unter dem Plan? Und ändere Rot auf 125.", audit).say).toContain(
    "Vom Plan von 500 sind 55 Einheiten übrig.",
  );
});

it("changes nothing for a question and says what it did not do", () => {
  const [audit] = fixtures();
  expect(talk("Does everything still add up?", audit)).toMatchObject({
    changed: false,
    say: "Yes, the figures and the sentences about them fit the table. The total is 440 units.",
  });
  expect(talk("Stimmt noch alles?", audit).say).toContain("Ja, ");
  expect(talk("Correct the title and set Red to 125", audit).say).toContain("more than I can do");
  expect(talk("Red 125, Green 90", audit).say).toContain("no “Green” in this report");
});

it("drafts from a name and a figure that belong together", () => {
  const draft = (prompt: string) => wordsOf(talk(prompt).report)[2];
  expect(draft("Write a first draft: Blue made 165")).toBe("Team Units, Blue 165, Total 165");
  expect(draft("Write a first draft for the night shift: Alpha 10, Beta 20")).toBe(
    "Team Units, Alpha 10, Beta 20, Total 30",
  );
  const examples = talk("Write a first draft about the storm on line 3");
  expect(wordsOf(examples.report)[2]).toBe("Team Units, Red 120, Blue 150, Gold 170, Total 440");
  expect(examples.say).toContain("The figures are examples.");
});

it("points to a sentence in other words that names a team or a figure", () => {
  const [audit] = fixtures();
  if (!audit) throw Error("Missing report");
  const words = "Blue came close behind.";
  const draft = example(0, { "author-note": words });
  const written = { ...audit, state: { ...audit.state, draft } };
  const hint = "I can’t judge the sentence “Blue came close behind”. Please check it.";
  expect(talk("Blue made 180 units", written).say).toContain(hint);
  expect(talk("Does it still add up?", written).say).toContain(hint);
  const typed = example(0, { "author-note": words, "Total-value": "450" });
  const outdated = { ...audit, state: { ...audit.state, draft: typed } };
  const offered = talk("Suggest the corrections, do not change the report", outdated);
  expect(offered).toMatchObject({ changed: false, say: expect.stringContaining(hint) });
  expect(offered.say).toContain("I suggested changes: the total.");
  expect(talk("Schlage die Korrekturen vor", outdated).say).toContain(
    "Den Satz „Blue came close behind“",
  );
  expect(talk("Blue made 180 units", audit).say).not.toContain("check");
  // A figure that the table never had is one that nobody else can judge.
  const own = example(0, { "author-note": "Together they made 440 units. Two of 12 were late." });
  const { say } = talk("Stimmt noch alles?", { ...audit, state: { ...audit.state, draft: own } });
  expect(say).not.toContain("Ja, ");
  expect(say).toContain("„Together they made 440 units“ und „Two of 12 were late“");
  const source = example(0, { "author-note": "Source: Counter of line 3." });
  const noted = { ...audit, state: { ...audit.state, draft: source } };
  expect(talk("Does it still add up?", noted).say).toContain("Yes, ");
});

it("names what does not fit the table when it is asked", () => {
  const [audit] = fixtures();
  if (!audit) throw Error("Missing report");
  const recommendation = "Please watch. Keep 60 units of capacity in reserve. Hold them.";
  const draft = example(0, { recommendation, "Red-value": "130", "Total-value": "450" });
  const typed = { ...audit, state: { ...audit.state, draft } };
  expect(talk("Does it still add up?", typed).say).toBe(
    "Not quite: I would change “Keep 60 units of capacity in reserve”. Say “Correct the report” and I do it.",
  );
  const copy = "Keep 60 units of capacity in reserve.";
  const twice = example(0, { recommendation: copy + " " + copy, "Red-value": "130" });
  expect(
    talk("Send the report to Mira", { ...audit, state: { ...audit.state, draft: twice } }).say,
  ).toContain("“Keep 60 units of capacity in reserve”");
  const more = example(0, { "Gold-value": "160" });
  expect(
    talk("Stimmt noch alles?", { ...audit, state: { ...audit.state, draft: more } }).say,
  ).toContain(
    "die Summe, „Gold led the shift with 170 units“ und „Keep 60 units of capacity in reserve“ anpassen",
  );
});

it("leaves nothing out when a message only says once more that the figure is to be corrected", () => {
  for (const text of [
    "Blue hat 165 gemacht, bitte korrigiere das",
    "Blue made 165, please correct that",
    "Blue made 165. Please update the report accordingly.",
    "Blau hat 165, ändere es bitte.",
    "Blue made 165, can you fix that too?",
    "Blau hat 165, kannst du das bitte anpassen?",
  ]) {
    expect(requestOf(text)).toMatchObject({ kind: "correct" });
    expect(requestOf(text)).not.toHaveProperty("beyond");
  }
  for (const text of ["Blue made 165, please correct that title", "Blue made 165, delete that"])
    expect(requestOf(text)).toMatchObject({ kind: "correct", beyond: "work" });
});

it("suggests a request that does something in the report", () => {
  expect(suggestedAsk(example(0), undefined)).toBe("askFigure");
  expect(suggestedAsk(example(0), requestOf("Red made 120 units, Blue 150"))).toBe("askFigure");
  expect(suggestedAsk(example(0), requestOf("Blue made 165, not 150"))).toBe("askCheck");
  const typed = example(0, { "Red-value": "130" });
  expect(suggestedAsk(typed, undefined)).toBe("ask");
  const done = talk("Blue made 165, not 150", fixtures()[0]).report;
  expect(suggestedAsk(done, requestOf("Blue made 165, not 150"))).toBe("askCheck");
  expect(suggestedAsk(done, requestOf("Does it still add up?"))).toBe("askLeader");
  expect(suggestedAsk(talk("Add a note: dry run").report, undefined)).toBe("askNote");
});

it("sends only to somebody with an address", () => {
  expect(nameOf("Mira in planning")).toBe("Mira");
  expect(addressed("Mira")).toBe("Mira · mira@example.com");
  expect(nameOf("tom@example.com")).toBe("tom@example.com");
  expect(nameOf("Tom")).toBe(undefined);
});

it("asks for a source instead of inventing one", () => {
  expect(talk("Add a source note")).toMatchObject({ changed: false });
  expect(talk("Füge eine Quellenangabe hinzu.").say).toContain("Welche Quelle");
  const { report } = talk("Bitte ergänze eine Quellenangabe: Zähler der Linie 3");
  expect(wordsOf(report)).toEqual(["Quelle: Zähler der Linie 3."]);
});

it("tells the language of a request", () => {
  expect(["Correct the report", "Korrigiere den Bericht", "Mira"].map(languageOf)).toEqual([
    "en",
    "de",
    undefined,
  ]);
});

it("reads whole numbers only", () => {
  expect(["1250", "1,250", "1.250", "12.5", "abc", ""].map(wholeNumber)).toEqual([
    1250,
    1250,
    1250,
    undefined,
    undefined,
    undefined,
  ]);
});

it("changes the named figure and what follows from it, with what the author typed", () => {
  const typed = example(0, { "Red-value": "130" });
  expect(corrected(typed, new Map([["Blue", 175]]))).toEqual({
    "Blue-value": "175",
    "Total-value": "475",
    ranking: "Blue led the shift with 175 units.",
    recommendation: "Keep 25 units of capacity in reserve.",
  });
});

it("corrects the total and the sentences and changes no row", () => {
  const [audit] = fixtures();
  expect(talk("Correct the report", audit)).toMatchObject({
    changed: false,
    say: "Everything I can check fits the table already, so I changed nothing.",
  });
  expect(corrected(example(0, { "Gold-value": "160" }))).toEqual({
    "Total-value": "430",
    ranking: "Gold led the shift with 160 units.",
    recommendation: "Keep 70 units of capacity in reserve.",
  });
});

it("keeps what stands around a sentence", () => {
  const recommendation = "Please watch. Keep 60 units of capacity in reserve. Hold them.";
  expect(corrected(example(0, { recommendation, "Red-value": "130" }))).toMatchObject({
    recommendation: "Please watch. Keep 50 units of capacity in reserve. Hold them.",
  });
});

it("names the row that holds no number", () => {
  expect(corrected(example(0, { "Blue-value": "many" }))).toEqual({ bad: "Blue" });
  expect(corrected(example(0, { "Blue-value": "many" }), new Map([["Blue", 150]]))).toMatchObject({
    "Blue-value": "150",
  });
});

it("states a tie and a total above the plan, and finds these sentences again", () => {
  const facts = (named: Named): Facts => {
    const sheet = sheetOf(example(0));
    const now = sheet && work(sheet, named);
    if (!now || "bad" in now) throw Error("Missing figures");
    return now;
  };
  const { ranking, recommendation } = statements(facts(new Map([["Blue", 170]])));
  expect(ranking).toBe("Blue and Gold led the shift with 170 units each.");
  const over = statements(facts(new Map([["Blue", 260]]))).recommendation;
  expect(over).toBe("The shift went 50 units over the plan, so nothing is left in reserve.");
  const tied = example(0, { ranking, recommendation: over });
  expect(corrected(tied, new Map([["Blue", 150]]))).toEqual({
    ranking: "Gold led the shift with 170 units.",
    recommendation: "Keep 60 units of capacity in reserve.",
  });
  expect(recommendation).toBe("Keep 40 units of capacity in reserve.");
});
