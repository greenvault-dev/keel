// The scripted assistant: what it would change for a request, and what it answers. It sees the report only through
// its tools, as a model would, so nothing here reads the store.
import type { ScriptedStep, ScriptedTurn } from "@keel-kit/agent-contract/testing/messages-client";
import { jsonEqual } from "@keel-kit/base";
import {
  type ChangeSet,
  compareReports,
  contentAt,
  type DocumentState,
  isApplied,
  isBlank,
  isOpen,
  type Report,
  replace,
  wholeWords,
  workbookEdit,
  workbookTable,
} from "@keel-kit/documents";
import { asChanges, delivered, hint, outcome, placed, reply, restOf } from "./answers.ts";
import {
  type Correction,
  counts,
  formatter,
  givenRows,
  inLine,
  type Row,
  sheetOf,
  statements,
  unfit,
  work,
} from "./figures.ts";
import { begin, step } from "./job.ts";
import { TEAM_LOGS } from "./logs.ts";
import { nameOf } from "./people.ts";
import { type Figures, languageOf, type Request, withoutAside } from "./request.ts";
import { type Voice, voices } from "./sentences.ts";
import { ANSWERS, isReady, mayStart, type Open, pending, talkOf } from "./talk.ts";
import {
  type Change,
  ChangedSchema,
  DRAFT,
  FAILED,
  MOVED,
  ReadSchema,
  type Sent,
  SentSchema,
  workbookTools,
} from "./tools.ts";
import { workbookPlan } from "./workbook-assistant.ts";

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
  const book = workbookTable(draft);
  const idOf = (title: string) => id + "-" + changes.findIndex((change) => change.title === title);
  for (const { title, needs, restsOn = [], edits = [], add = [] } of changes) {
    if (edits.some(({ place, before }) => contentAt(draft, place)?.text !== before))
      return undefined;
    // The assistant writes whole sentences. Only the words that differ are the change, so whatever the author adds
    // beside them meanwhile stays.
    if (book && add.length) return undefined;
    const changed = book
      ? workbookEdit(draft, Object.fromEntries(edits.map(({ place, after }) => [place, after])))
      : replace(
          draft,
          edits.map(({ place, before, after }) => ({
            range: { id: place, from: 0, to: before.length },
            before,
            after,
          })),
        )?.report;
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
      edits: compareReports(draft, changed),
      ...(needs !== undefined && { dependsOn: [idOf(needs)] }),
      ...(basis.length > 0 && { restsOn: basis }),
      ...(added.length > 0 && {
        structure: {
          before: draft,
          after: { blocks: [...(isBlank(draft) ? [] : changed.blocks), ...added] },
        },
      }),
    });
  }
  return { id, documentId: state.id, base: state.head, generation: state.generation, groups };
}

type Group = ChangeSet["groups"][number];
/** Leaves out what the report says already, and what waits as a suggestion of the same conversation. */
export function stillNeeded(
  state: DocumentState,
  source: Report,
  set: ChangeSet,
): { set: ChangeSet; waits: string[] } {
  const proposed = { ...state, changes: [...state.changes, set] };
  const open = state.changes
    .filter(({ origin }) => origin && origin.sessionKey === set.origin?.sessionKey)
    .flatMap(({ groups }) => groups.filter((group) => isOpen(state, group)));
  const results = (group: Group) =>
    group.edits.map((edit, i) => {
      const { id } = edit.range;
      const text = contentAt(source, id)?.text ?? "";
      return [id, (group.words?.[i] ?? wholeWords(text, edit)).after];
    });
  const same = (a: Group, b: Group) =>
    !a.structure && !b.structure && a.title === b.title && jsonEqual(results(a), results(b));
  const waiting = new Map<string, string>();
  const waits: string[] = [];
  const groups = set.groups.filter((group) => {
    if (isApplied(proposed, group)) return false;
    const known = open.find((other) => same(other, group));
    if (!known) return true;
    waiting.set(group.id, known.id);
    waits.push(group.title);
    return false;
  });
  const left = new Set([...groups.map(({ id }) => id), ...waiting.values()]);
  return {
    set: {
      ...set,
      groups: groups.map(({ dependsOn = [], ...group }) => {
        const needs = dependsOn.map((id) => waiting.get(id) ?? id).filter((id) => left.has(id));
        return { ...group, ...(needs.length && { dependsOn: needs }) };
      }),
    },
    waits,
  };
}

/** What came of a request once the report was read: an answer, or changes to make and what to say of them. */
export type Plan =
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

const answers = (say: string): ScriptedStep => ({ say, waitMs: 400 });

/** What needs no look at the report. */
function atOnce(request: Request, voice: Voice, sent: readonly Sent[]) {
  const { t } = voice;
  switch (request.kind) {
    case "unknown":
      return t("help");
    case "no":
      return t("kept");
    case "sent":
      return reply(request, { sent }, voice);
    case "note":
      return request.text ? undefined : t(request.source ? "whichSource" : "whichNote");
    case "check":
    case "send": {
      const { to } = request;
      if (to && nameOf(to)) return undefined;
      if (request.kind === "check" && !request.send) return undefined;
      return [...(to ? [t("stranger", { to })] : []), t("recipient")].join(" ");
    }
    default:
      return undefined;
  }
}

/** Hands a check to a task of its own, in the words of the person. */
function handOver({ text, request, calls }: Open, { t }: Voice): ScriptedStep {
  const [started] = calls.flatMap(({ result }) => result ?? []);
  if (started) return answers(t(started.failed ? "notStarted" : "handedOver"));
  const { to } = request.kind === "check" ? request : {};
  const words = withoutAside(text);
  // The recipient may have come with a second message.
  const known = to === undefined || words.includes(to);
  const input = {
    title: t("jobTitle"),
    request: known ? words : `${words} ${t("sendTo", { to: nameOf(to) ?? to })}`,
    reads: [TEAM_LOGS],
  };
  return { waitMs: 400, call: { tool: "start_task", input } };
}

/** What the assistant does next for one request: it reads, does one thing and says what came of it. */
function next(item: Open, sent: readonly Sent[], book: boolean): ScriptedStep {
  const { text, said, request } = item;
  const voice = voices[languageOf(text) ?? languageOf(said) ?? "en"];
  const { t, list, revision } = voice;
  const { also = [], beyond } = request;
  const now = book ? undefined : atOnce(request, voice, sent);
  if (request.kind === "check" && !now) return handOver(item, voice);
  const [read, done] = item.calls.flatMap(({ result }) => (result ? [result] : []));
  if (!read) {
    const looks = !now || also.some(({ kind }) => kind === "ask");
    const version = request.kind === "send" && request.revision;
    const input = version ? { version: String(version) } : {};
    return looks
      ? { waitMs: 400, call: { tool: book ? workbookTools.read : "read_report", input } }
      : say(now);
  }
  if (read.failed) return { say: t("closed") };
  const { title, report, saved, newest, selection } = ReadSchema.parse(JSON.parse(read.text));

  /** What came of the request, with the answers to the questions beside it. What asks something back comes last. */
  function say(what: string, after?: Report): ScriptedStep {
    const rest = [
      ...also.map((question) => reply(question, { sent, report: after }, voice)),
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
      if (done.text === MOVED) return say(t("unfitNow") + " " + t("mayFix"), report);
      if (done.failed) return say(failure || t("held"), report);
      return say(delivered(SentSchema.parse(JSON.parse(done.text)), voice), report);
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
  if (request.kind === "ask") return say(reply(request, { sent, report }, voice), report);

  const plan = book
    ? workbookPlan(report, text, selection, voice)
    : request.kind === "correct"
      ? correct(report, request, voice)
      : request.kind === "note"
        ? note(request, voice)
        : isBlank(report)
          ? firstDraft({ named: new Map(), unclear: [], loose: false }, {}, voice)
          : { say: t("written") };
  if ("say" in plan) return say(plan.say, report);
  if (!done) {
    const tools = book ? workbookTools : { suggest: "suggest_changes", edit: "edit_report" };
    const tool = plan.suggest ? tools.suggest : tools.edit;
    return { waitMs: 400, call: { tool, input: { changes: plan.changes } } };
  }
  if (done.failed) return say(book ? t("cellsKept") : failure || t("kept"), report);
  const { applied, suggested, report: after } = ChangedSchema.parse(JSON.parse(done.text));
  if (!applied.length) return say(plan.offer, after);
  const titles = list(suggested.map((name) => `“${name}”`));
  const rest = suggested.length ? " " + t("waiting", { titles }) : "";
  return say(plan.done(applied, after) + rest, after);
}

/** What the assistant does next. Several requests that came one after another are answered in their order. */
export function assistant(turn: ScriptedTurn): ScriptedStep {
  const book = !!turn.request.tools?.some(({ name }) => name.endsWith(workbookTools.read));
  const { open, job, said, sent, parked } = talkOf(turn, book);
  if (job) return step(job, said, sent);
  const words: string[] = [];
  const joined = ({ say, ...rest }: ScriptedStep): ScriptedStep => ({
    ...rest,
    say: [...words, ...(say ? [say] : [])].join(ANSWERS),
  });
  for (const item of open) {
    const { request, text } = item;
    const own =
      request.kind === "check" && isReady(request) && !(request.background && mayStart(turn));
    const made = own ? step(begin(request, text), said, sent) : next(item, sent, book);
    if (made.call) return joined(made);
    if (made.say) words.push(made.say);
  }
  const { t } = voices[languageOf(open.at(-1)?.text ?? "") ?? languageOf(said) ?? "en"];
  // A question of the assistant stays its last word.
  if (parked && !pending(words.at(-1) ?? "")) words.push([words.pop(), t("resume")].join(" "));
  return answers(words.join(ANSWERS) || t("help"));
}
