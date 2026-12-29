// The scripted assistant: what it would change for a request, and what it answers. It sees the report only through
// its tools, as a model would, so nothing here reads the store.
import type { ScriptedStep, ScriptedTurn } from "@keel-kit/agent-contract/testing/messages-client";
import {
  type ChangeSet,
  compareReports,
  contentAt,
  type DocumentState,
  isBlank,
  type Report,
  replace,
} from "@keel-kit/documents";
import { z } from "zod";
import {
  type Correction,
  counts,
  formatter,
  givenRows,
  inLine,
  inOtherWords,
  type Named,
  type Row,
  type Sheet,
  sentencesOf,
  sheetOf,
  statements,
  unfit,
  work,
} from "./figures.ts";
import { nameOf } from "./people.ts";
import {
  type Figures,
  languageOf,
  type Pending,
  type Question,
  type Request,
  requestOf,
} from "./request.ts";
import { type Voice, voices } from "./sentences.ts";
import {
  type Change,
  ChangedSchema,
  DRAFT,
  FAILED,
  MOVED,
  ReadSchema,
  SentSchema,
} from "./tools.ts";

const cellsOf = (row: readonly string[], id: string) =>
  row.map((text, i) => ({ id: id + "-" + i, text, marks: [] }));

/** The changes as a change set against the report that was read. Undefined when a place has other words. */
export function changeSet(
  state: DocumentState,
  id: string,
  changes: readonly Change[],
): ChangeSet | undefined {
  const { draft } = state;
  const groups: ChangeSet["groups"] = [];
  const idOf = (title: string) => id + "-" + changes.findIndex((change) => change.title === title);
  for (const { title, needs, restsOn = [], edits = [], add = [] } of changes) {
    if (edits.some(({ place, before }) => contentAt(draft, place)?.text !== before))
      return undefined;
    // The assistant writes whole sentences. Only the words that differ are the change, so whatever the author adds
    // beside them meanwhile stays.
    const changed = replace(
      draft,
      edits.map(({ place, before, after }) => ({
        range: { id: place, from: 0, to: before.length },
        before,
        after,
      })),
    );
    if (!changed) return undefined;
    const own = idOf(title);
    const basis = [...restsOn];
    const added = add.map((block, i): Report["blocks"][number] => {
      const at = own + "-" + i;
      if (block.kind !== "table") return { ...block, id: at, marks: [] };
      const rows = block.rows.map((row, r) => ({
        id: at + "-" + r,
        cells: cellsOf(row, at + "-" + r),
      }));
      const figures = block.given.flatMap((r) => rows[r]?.cells.slice(1) ?? []);
      basis.push(at, ...figures.map((cell) => cell.id));
      return { id: at, kind: "table", rows };
    });
    groups.push({
      id: own,
      title,
      status: "pending",
      edits: compareReports(draft, changed.report),
      ...(needs !== undefined && { dependsOn: [idOf(needs)] }),
      ...(basis.length > 0 && { restsOn: basis }),
      ...(added.length > 0 && {
        structure: {
          before: draft,
          after: { blocks: [...(isBlank(draft) ? [] : changed.report.blocks), ...added] },
        },
      }),
    });
  }
  return { id, documentId: state.id, base: state.head, generation: state.generation, groups };
}

/** The corrections as changes to undo or decide one by one. The total and the sentences follow from the table. */
export function asChanges(
  corrections: readonly Correction[],
  { t }: Voice,
  report: Report,
): Change[] {
  const figures = t("figures");
  const { rows: [row] = [], total } = sheetOf(report) ?? {};
  const table = report.blocks.find(
    (block) =>
      block.kind === "table" && row && contentAt({ blocks: [block] }, row.place) !== undefined,
  );
  const places = corrections.flatMap(({ about, edits }) => (about === "figures" ? edits : []));
  const given = places.map(({ place }) => place).filter((place) => place !== total?.place);
  return corrections.map(({ about, edits }) => ({
    title: t(about),
    edits,
    ...(table && { restsOn: [table.id, ...(about === "figures" ? given : [])] }),
    ...(about !== "figures" && corrections[0]?.about === "figures" && { needs: figures }),
  }));
}

/** What came of a request once the report was read: an answer, or changes to make and what to say of them. */
type Plan =
  | { say: string }
  | {
      changes: Change[];
      suggest: boolean;
      done(applied: string[], after: Report): string;
      offer: string;
    };

type Correct = Extract<Request, { kind: "correct" }>;
/** What was asked for as well and has to wait. */
const waiting = ({ send, note: noted }: Partial<Correct>, { t }: Voice) => [
  ...(noted ? [t("noteLater")] : []),
  ...(send ? [t("later")] : []),
];

function firstDraft(
  { named, unclear }: Figures,
  { suggest = false, ...left }: Partial<Correct>,
  voice: Voice,
): Plan {
  const { t, list } = voice;
  const own = [...named].filter(([name]) => name !== "Produced" && name !== "Planned");
  const teams = own.length ? own : Object.entries(counts);
  const rows = teams.map(
    ([name, value], i): Row => ({ name, place: String(i), text: String(value) }),
  );
  const planned = named.get("Planned");
  const plan =
    planned === undefined ? undefined : { name: "Planned", place: "", text: String(planned) };
  const facts = work({ rows, plan, teams: true });
  if ("bad" in facts) return { say: t("failed") };
  const table = [
    ["Team", "Units"],
    ...teams.map(([name, value]) => [name, formatter.count(value)]),
    ["Total", formatter.count(facts.total)],
    ...(plan ? [["Planned", formatter.count(facts.plan)]] : []),
  ];
  const { ranking, recommendation } = statements(facts);
  const add: Change["add"] = [
    { kind: "heading", text: "Shift summary" },
    { kind: "paragraph", text: ranking },
    {
      kind: "table",
      rows: table,
      given: table.flatMap(([name], i) => (i && name !== "Total" ? [i] : [])),
    },
    // Only a plan that somebody gave can say what is left of it.
    ...(plan ? [{ kind: "paragraph" as const, text: recommendation }] : []),
  ];
  const more = [
    ...(own.length ? [] : [t("examples")]),
    ...(named.has("Produced") ? [t("sum")] : []),
    ...(unclear.length ? [t("leftOut", { names: list(unclear) })] : []),
    ...waiting(left, voice),
  ];
  return {
    changes: [{ title: t("draft"), add }],
    suggest,
    done: (_, after) =>
      [t("drafted"), ...(own.length ? [outcome(after, voice)] : []), ...more].join(" "),
    offer: [t("offered"), ...more].join(" "),
  };
}

/** The figures that this report has a row for, by the name the row has. */
function placed(figures: Named, sheet: Sheet) {
  const rows = givenRows(sheet);
  const found = new Map<string, number>();
  const lost: string[] = [];
  for (const [name, value] of figures) {
    const row = rows.find((r) => r.name.toLowerCase() === name.toLowerCase());
    if (row) found.set(row.name, value);
    else lost.push(name);
  }
  return { found, lost };
}
/** Sentences of the report as an answer names them. */
const quoted = (sentences: readonly string[], { t }: Voice): string[] =>
  sentences.map((text) => {
    const words = text.replace(/\.$/, "");
    return t("quote", { text: words.length > 80 ? words.slice(0, 79).trimEnd() + "…" : words });
  });
/** A sentence that somebody wrote in other words is not brought in line, so the answer names it. A source note says
 * nothing about the table. */
function hint(report: Report, voice: Voice): string[] {
  const { t, list } = voice;
  const sources = Object.values(voices).map((v) => v.t("source", { text: "" }));
  const own = inOtherWords(report).filter((text) => !sources.some((s) => text.startsWith(s)));
  return own.length ? [t("yours", { n: own.length, sentences: list(quoted(own, voice)) })] : [];
}
/** What of the total and the sentences these corrections change, in words. */
function restOf(corrections: readonly Correction[], report: Report, { t }: Voice): string[] {
  const total = sheetOf(report)?.total?.place;
  const places = corrections.flatMap(({ edits }) => edits.map(({ place }) => place));
  const n = corrections.reduce(
    (sum, { about, edits }) => (about === "figures" ? sum : sum + edits.length),
    0,
  );
  return [
    ...(total !== undefined && places.includes(total) ? [t("total")] : []),
    ...(n ? [t("sentences", { n })] : []),
  ];
}
function outcome(report: Report, { t, list }: Voice): string {
  const sheet = sheetOf(report);
  const now = sheet && work(sheet);
  if (!now || "bad" in now) return "";
  if (unfit(report).length) return t("moved");
  const { leaders, share, plan, reserve } = now;
  const total = formatter.count(now.total);
  const most = formatter.count(now.most);
  const said = sheet.teams
    ? t("teams", { n: leaders.length, total, most, names: list(leaders) })
    : t("output", { total, share });
  return reserve < 0 ? `${said} ${t("over", { over: -reserve, plan })}` : said;
}

function correct(report: Report, request: Correct, voice: Voice): Plan {
  const { figures, suggest } = request;
  const { t, list } = voice;
  const { named, unclear, loose } = figures;
  if (isBlank(report))
    return named.size
      ? firstDraft(figures, request, voice)
      : { say: t("nothing") + " " + t("mayDraft") };
  const sheet = sheetOf(report);
  if (!sheet) return { say: t("noTable") };
  const { found, lost } = placed(named, sheet);
  const all = givenRows(sheet);
  const names = list(all.map(({ name }) => name));
  if (!found.size) {
    const known = (name: string) => all.some((row) => row.name === name);
    const [missing] = [...lost, ...unclear].filter((name) => !known(name));
    if (sheet.teams && missing === "Produced") return { say: t("sum") };
    if (missing) return { say: t("unknown", { name: missing, names }) };
    if (unclear[0]) return { say: t("figure", { name: unclear[0] }) };
    if (loose) return { say: t("which", { names, example: all[0]?.name ?? "" }) };
  }
  const facts = work(sheet, found);
  if ("bad" in facts)
    return { say: t("unreadable", { text: facts.bad.text, name: facts.bad.name }) };
  const corrections = inLine(report, sheet, found, facts);
  if (!corrections.length) return { say: [t("matching"), ...hint(report, voice)].join(" ") };

  function describe(of: readonly Correction[]) {
    const places = of.flatMap(({ about, edits }) => (about === "figures" ? edits : []));
    const changed = (row: Row) => places.some(({ place }) => place === row.place);
    return {
      set: all
        .filter(changed)
        .map(({ name }) => t("set", { name, value: formatter.count(found.get(name) ?? 0) })),
      rest: restOf(of, report, voice),
    };
  }
  const more = [
    ...lost.map((name) => (sheet.teams && name === "Produced" ? t("sum") : t("absent", { name }))),
    ...(found.size && unclear.length ? [t("missing", { names: list(unclear) })] : []),
    ...waiting(request, voice),
  ];
  const every = describe(corrections);
  return {
    changes: asChanges(corrections, voice, report),
    suggest,
    done(applied, after) {
      const { set, rest } = describe(corrections.filter(({ about }) => applied.includes(t(about))));
      const what = list(set);
      const did = !what
        ? t("aligned", { rest: list(rest) })
        : rest.length
          ? t("changedToo", { what, rest: list(rest) })
          : t("changed", { what });
      const complete = applied.length === corrections.length;
      const said = [did, ...(complete ? [outcome(after, voice)] : []), ...hint(after, voice)];
      return [...said, ...more].filter(Boolean).join(" ");
    },
    offer: [
      t("suggested", { what: list([...every.set, ...every.rest]) }),
      ...hint(report, voice),
      ...more,
    ].join(" "),
  };
}

function note(
  { source, text: said = "", suggest }: Extract<Request, { kind: "note" }>,
  { t }: Voice,
): Plan {
  const text = source ? t("source", { text: said }) : said;
  const title = t(source ? "sourceNote" : "note");
  const changes = [{ title, add: [{ kind: "paragraph" as const, text }] }];
  return { changes, suggest, done: () => t("noted"), offer: t("offered") };
}

function answer(report: Report, request: Extract<Request, { kind: "ask" }>, voice: Voice): string {
  const { t, list } = voice;
  if (isBlank(report)) return t("empty") + " " + t("mayDraft");
  const sheet = sheetOf(report);
  if (!sheet) return t("noTable");
  const facts = work(sheet);
  if ("bad" in facts) return t("unreadable", { text: facts.bad.text, name: facts.bad.name });
  if ("name" in request) {
    const row = givenRows(sheet).find(({ name }) => name === request.name);
    if (row) return t("stands", { name: row.name, value: row.text });
    return t("unknown", {
      name: request.name,
      names: list(givenRows(sheet).map(({ name }) => name)),
    });
  }
  const { leaders, most, total, plan, share, reserve } = facts;
  switch (request.topic) {
    case "leader":
      return leaders.length
        ? t("leader", { n: leaders.length, names: list(leaders), most })
        : t("noTeams");
    case "reserve":
      return reserve > 0 ? t("reserve", { reserve, plan }) : t("noReserve", { total, plan });
    case "check": {
      const rest = unfit(report).flatMap(({ about, edits }) => {
        if (about === "figures") return [t("total")];
        const changed = edits.flatMap(({ before, after }) => {
          const kept = sentencesOf(after);
          return sentencesOf(before).filter((text) => !kept.includes(text));
        });
        return quoted(changed, voice);
      });
      const own = hint(report, voice);
      const said = rest.length
        ? t("differs", { rest: list(rest) })
        : t(own.length ? "fitsPartly" : "fits", { total });
      return [said, ...own].join(" ");
    }
    default:
      return t("sumIs", { total, share, plan });
  }
}

const TextSchema = z.object({ type: z.literal("text"), text: z.string() });
const MessageSchema = z.object({ role: z.string(), content: z.unknown() });
const ResultSchema = z.object({
  type: z.literal("tool_result"),
  is_error: z.literal(false),
  content: z.string(),
});
type Send = Extract<Request, { kind: "send" }>;
/** What the assistant said last, what it has sent and what it was asked to send, from the conversation that a model
 * would get too. */
function memory({ request }: ScriptedTurn) {
  let said = "";
  let order: Send | undefined;
  const sent: z.infer<typeof SentSchema>[] = [];
  for (const message of request.messages) {
    const { role, content } = MessageSchema.parse(message);
    for (const block of Array.isArray(content) ? content : []) {
      const text = TextSchema.safeParse(block).data?.text;
      if (text && role === "assistant") said = text;
      else if (text) order = sending(requestOf(text, pending(said)), said, order);
      const result = ResultSchema.safeParse(block).data?.content;
      const done = result?.startsWith("{") && SentSchema.safeParse(JSON.parse(result)).data;
      if (done) sent.push(done);
    }
  }
  return { said, sent, order };
}
/** An answer such as “Mira” or “Send it as it is” completes what was asked for before. */
function sending(request: Request, said: string, before: Send | undefined): Send | undefined {
  if (request.kind !== "send") return undefined;
  if (!pending(said) || !before) return request;
  const { to = before.to, revision = before.revision } = request;
  return { ...request, to, revision };
}
function pending(said: string): Pending {
  for (const { t } of Object.values(voices)) {
    if (said.endsWith(t("recipient"))) return "recipient";
    if (said.endsWith(t("mayDraft"))) return "draft";
    if (said.endsWith(t("whichSource"))) return "source";
    if (said.endsWith(t("whichNote"))) return "note";
    if (said.endsWith(t("mayFix"))) return "unfit";
  }
  return undefined;
}
const answers = (say: string): ScriptedStep => ({ say, waitMs: 400 });
const capital = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);

/** What needs no look at the report. */
function atOnce(request: Request, { t }: Voice, reply: (question: Question) => string) {
  switch (request.kind) {
    case "unknown":
      return t("help");
    case "no":
      return t("kept");
    case "sent":
      return reply(request);
    case "note":
      return request.text ? undefined : t(request.source ? "whichSource" : "whichNote");
    case "send": {
      const { to } = request;
      if (to && nameOf(to)) return undefined;
      return [...(to ? [t("stranger", { to })] : []), t("recipient")].join(" ");
    }
    default:
      return undefined;
  }
}

/** What the assistant does next: it reads, does one thing and says what came of it. */
export function assistant(turn: ScriptedTurn): ScriptedStep {
  const { prompt, results } = turn;
  const { said, sent, order } = memory(turn);
  const voice = voices[languageOf(prompt) ?? languageOf(said) ?? "en"];
  const { t, list, revision } = voice;
  const request = order ?? requestOf(prompt, pending(said));
  const { also = [], beyond } = request;
  function reply(question: Question, report?: Report): string {
    if (question.kind === "ask") return report ? answer(report, question, voice) : "";
    const got = sent.map((s) => t("got", { to: s.to, version: revision(s.revision) }));
    return got.length ? t("gotAll", { list: list(got) }) : t("gotNone");
  }
  const now = atOnce(request, voice, reply);
  const [read, done] = results;
  if (!read) {
    const looks = !now || also.some(({ kind }) => kind === "ask");
    const version = request.kind === "send" && request.revision;
    const input = version ? { version: String(version) } : {};
    return looks ? { waitMs: 400, call: { tool: "read_report", input } } : say(now);
  }
  if (read.failed) return { say: t("closed") };
  const { title, report, saved, newest } = ReadSchema.parse(JSON.parse(read.text));

  /** What came of the request, with the answers to the questions beside it. What asks something back comes last. */
  function say(what: string, after?: Report): ScriptedStep {
    const rest = [
      ...also.map((question) => reply(question, after)),
      ...(beyond ? [t(beyond === "work" ? "beyond" : "unanswered")] : []),
    ];
    const all = pending(what) ? [...rest, what] : [what, ...rest];
    return answers(all.join(" "));
  }
  if (now) return say(now, report);
  const failure = done?.failed && done.text.startsWith(FAILED) && t("failed");

  if (request.kind === "send") {
    const to = nameOf(request.to ?? "") ?? "";
    const { revision: wanted = saved ?? undefined } = request;
    if (done) {
      if (done.text === FAILED + MOVED) return say(t("unfitNow") + " " + t("mayFix"), report);
      if (done.failed) return say(failure || t("held"), report);
      const { revision: n } = SentSchema.parse(JSON.parse(done.text));
      return say(capital(t("sent", { to, version: revision(n) })), report);
    }
    if (wanted !== undefined && (wanted < 1 || wanted > newest))
      return say(t("noRevision", { version: revision(wanted), newest: revision(newest) }), report);
    if (request.revision === undefined && isBlank(report))
      return say(t("empty") + " " + t("mayDraft"), report);
    const doubts = restOf(unfit(report), report, voice);
    if (doubts.length && !request.asIs)
      return say(t("unfit", { rest: list(doubts) }) + " " + t("mayFix"), report);
    const version = wanted === undefined ? DRAFT : String(wanted);
    return { waitMs: 400, call: { tool: "send_report", input: { to, report: title, version } } };
  }
  if (request.kind === "ask") return say(reply(request, report), report);

  const plan =
    request.kind === "correct"
      ? correct(report, request, voice)
      : request.kind === "note"
        ? note(request, voice)
        : isBlank(report)
          ? firstDraft({ named: new Map(), unclear: [], loose: false }, {}, voice)
          : { say: t("written") };
  if ("say" in plan) return say(plan.say, report);
  if (!done) {
    const tool = plan.suggest ? "suggest_changes" : "edit_report";
    return { waitMs: 400, call: { tool, input: { changes: plan.changes } } };
  }
  if (done.failed) return say(failure || t("kept"), report);
  const { applied, suggested, report: after } = ChangedSchema.parse(JSON.parse(done.text));
  if (!applied.length) return say(plan.offer, after);
  const titles = list(suggested.map((name) => `“${name}”`));
  const rest = suggested.length ? " " + t("waiting", { titles }) : "";
  return say(plan.done(applied, after) + rest, after);
}
