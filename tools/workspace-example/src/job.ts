// A longer job: compare a report with the team logs, correct it and send it if that was asked for. Where it stands is
// read from the conversation each time: the list of steps that was written last, and what the tools answered since.
import { STEPS_TOOL, type Step } from "@keel-kit/agent-contract";
import type { ScriptedStep } from "@keel-kit/agent-contract/testing/messages-client";
import { NOT_RUN } from "@keel-kit/agent-messages";
import { contentAt, isBlank, type Report } from "@keel-kit/documents";
import { z } from "zod";
import { asChanges, delivered, hint, outcome, placed, reply } from "./answers.ts";
import {
  formatter,
  givenRows,
  inLine,
  sentencesOf,
  sheetOf,
  unfit,
  wholeNumber,
  work,
} from "./figures.ts";
import { counted, SourceSchema, TEAM_LOGS } from "./logs.ts";
import { nameOf } from "./people.ts";
import { isEnough, isGoOn, keepsBack, languageOf, type Request, requestOf } from "./request.ts";
import { type Voice, voices } from "./sentences.ts";
import {
  type Change,
  ChangedSchema,
  ChangesSchema,
  DeliveredSchema,
  DRAFT,
  FAILED,
  MOVED,
  ReadSchema,
  type Sent,
  UNDONE,
  WAITS,
} from "./tools.ts";

/** Whether a stop or a restart cut a call off, so nobody decided against it. */
export const wasCut = (text: string): boolean => text === UNDONE || text === NOT_RUN;

/** One call, with its result once there is one. */
export interface Call {
  tool: string;
  input: unknown;
  result?: { text: string; failed: boolean };
}
type Check = Extract<Request, { kind: "check" }>;
const KINDS = ["logs", "figures", "summary", "send"] as const;
type Kind = (typeof KINDS)[number];

/** The summary step corrects what no longer agrees with the table after editing its inputs. */
export function correcting(current: number): boolean {
  const kind = KINDS[current - 1];
  return kind === "figures" || kind === "summary";
}

export interface Job {
  request: Check;
  text: string;
  to: string | undefined;
  /** As written last. Without a list it has not begun. */
  steps: readonly Pick<Step, "status">[] | undefined;
  /** What the teams made according to their logs, once these were read. */
  logged: ReadonlyMap<string, number> | undefined;
  /** What a team made, where the report may not say so yet. The person’s word counts more than the logs. */
  figures: Map<string, number>;
  given: Map<string, number>;
  /** Such a figure came after the figures were done, or may have. */
  again: boolean;
  title: string;
  report: Report | undefined;
  /** Nothing has happened since the report was read. */
  fresh: boolean;
  /** This step has made its change. */
  changed: boolean;
  failures: number;
  /** What it changed, by place: how the place read before the first change and after the last one. */
  did: Map<string, { title: string; before: string; after: string }>;
  /** What it left for the author to decide, by title. */
  waits: Map<string, NonNullable<Change["edits"]>>;
  sent: Sent | undefined;
  /** It changed the report after it was sent. */
  since: boolean;
  /** Why it goes no further. */
  over: "denied" | "kept" | "held" | "failed" | "enough" | undefined;
  /** The person asked for it to go out and did not say to whom. */
  asksWhom: boolean;
  /** Messages that came while it works and have no answer yet. */
  unread: string[];
}

const StepsSchema = z.object({
  steps: z.array(z.object({ status: z.enum(["todo", "now", "done"]) })),
});
/** So often one step may fail before it gives up. */
const TRIES = 3;

export function begin(request: Check, text: string): Job {
  const { figures, to = "" } = request;
  return {
    request,
    text,
    to: nameOf(to),
    steps: undefined,
    logged: undefined,
    figures: new Map(figures.named),
    given: new Map(figures.named),
    again: false,
    title: "",
    report: undefined,
    fresh: false,
    changed: false,
    failures: 0,
    did: new Map(),
    waits: new Map(),
    sent: undefined,
    since: false,
    over: undefined,
    asksWhom: false,
    unread: [],
  };
}
/** The same job from its first step, with what the person has said about it since and what it has done. */
export function anew({ request, text, to, given, did }: Job): Job {
  const job = begin({ ...request, figures: { ...request.figures, named: given } }, text);
  return { ...job, to, did };
}
/** Whether it has steps left to do. */
export const isOpen = ({ steps }: Job): boolean =>
  steps?.some(({ status }) => status !== "done") ?? false;

/** A message that came meanwhile. It counts from here on. */
export function heard(job: Job, text: string): void {
  // The author may have typed too, so the report is read again.
  job.fresh = false;
  if (isGoOn(text)) return;
  job.unread.push(text);
  const request = requestOf(text);
  if (isEnough(text)) job.over = "enough";
  else if (keepsBack(text)) job.to = undefined;
  else if (request.kind === "send") {
    const to = nameOf(request.to ?? "");
    if (to) {
      job.to = to;
      if (job.over === "held") job.over = undefined;
    } else if (!request.to && !job.to) job.asksWhom = true;
  } else if (request.kind === "correct")
    for (const [name, value] of request.figures.named) {
      job.figures.set(name, value);
      job.given.set(name, value);
      job.again = true;
    }
}

/** What still waits for the author. One whose words the report has by now is decided. */
const waitsOf = ({ waits, report }: Job): string[] =>
  [...waits]
    .filter(([, edits]) =>
      edits.some(({ place, after }) => report && contentAt(report, place)?.text !== after),
    )
    .map(([title]) => title);

/** Notes what the assistant is about to do. */
export function called(job: Job, { tool, input }: Call): void {
  if (tool !== STEPS_TOOL) return;
  const { steps } = StepsSchema.parse(input);
  job.steps = steps;
  job.fresh = job.changed = false;
  job.failures = 0;
  const figures = steps[KINDS.indexOf("figures")]?.status;
  if (figures === "now") job.again = false;
  if (figures === "done") job.figures.clear();
}

function edited(job: Job, { input }: Call, text: string) {
  const { changes } = ChangesSchema.parse(input);
  const { applied, suggested, report } = ChangedSchema.parse(JSON.parse(text));
  for (const { title, edits = [] } of changes) {
    if (suggested.includes(title)) job.waits.set(title, edits);
    if (!applied.includes(title)) continue;
    if (job.sent) job.since = true;
    for (const { place, before, after } of edits)
      job.did.set(place, { title, before: job.did.get(place)?.before ?? before, after });
  }
  job.report = report;
  job.changed = true;
  job.fresh = false;
}
/** Notes what a tool answered. */
export function resulted(job: Job, call: Call): void {
  const { tool, result } = call;
  if (!result || tool === STEPS_TOOL || wasCut(result.text)) return;
  const { text, failed } = result;
  if (failed) {
    job.fresh = false;
    // The table moved on before it was sent, or a message came. What is missing comes first.
    if (text === MOVED || text === WAITS) return;
    if (text.startsWith(FAILED)) {
      if (tool === "read_source") job.over = "denied";
      else if (++job.failures >= TRIES) job.over = "failed";
    } else job.over = tool === "send_report" ? "held" : "kept";
    return;
  }
  if (tool === "read_source") {
    const source = SourceSchema.parse(JSON.parse(text));
    const made = counted(source);
    for (const [name, value] of made) if (!job.given.has(name)) job.figures.set(name, value);
    job.logged = made;
  } else if (tool === "read_report") {
    const { title, report } = ReadSchema.parse(JSON.parse(text));
    Object.assign(job, { title, report, fresh: true });
  } else if (tool === "send_report") {
    const { content, ...sent } = DeliveredSchema.parse(JSON.parse(text));
    job.sent = sent;
    if (content) job.report = content;
  } else edited(job, call, text);
}

/** What the figures should be in this report, by the name the row has. A report without teams gives what they made
 * together. */
function wanted({ figures }: Job, report: Report) {
  const sheet = sheetOf(report);
  if (!sheet || sheet.teams || figures.has("Produced")) return sheet && placed(figures, sheet);
  const made = [...figures].filter(([name]) => name !== "Planned");
  const all = made.reduce((sum, [, value]) => sum + value, 0);
  return { found: new Map(made.length ? [["Produced", all]] : []), lost: [] };
}
/** Why the figures of this report cannot be corrected. */
function obstacle(job: Job, report: Report, { t }: Voice): string | undefined {
  if (isBlank(report)) return t("empty");
  const sheet = sheetOf(report);
  if (!sheet) return t("noTable");
  const facts = work(sheet, wanted(job, report)?.found);
  return "bad" in facts
    ? t("unreadable", { text: facts.bad.text, name: facts.bad.name })
    : undefined;
}
/** Each figure is a change of its own, so one that the author was typing in does not keep the others back. */
function figureChanges(job: Job, report: Report, voice: Voice): Change[] {
  const sheet = sheetOf(report);
  const found = wanted(job, report)?.found;
  const facts = sheet && work(sheet, found);
  if (!found || !facts || "bad" in facts) return [];
  const corrections = inLine(report, sheet, found, facts);
  if (job.request.suggest) return asChanges(corrections, voice, report);
  const rows = givenRows(sheet);
  return corrections
    .filter(({ about }) => about === "figures")
    .flatMap(({ edits }) => edits)
    .flatMap((edit) => {
      const name = rows.find(({ place }) => place === edit.place)?.name;
      const value = name === undefined ? undefined : found.get(name);
      if (name === undefined || value === undefined) return [];
      return [{ title: voice.t("set", { name, value: formatter.count(value) }), edits: [edit] }];
    });
}

const TITLES = { logs: "stepLogs", figures: "stepFigures", summary: "stepSummary" } as const;
/** What of its work the report still says, in words: the figures it set, and what follows from them. What the author
 * wrote over is the author's. */
function standing({ did, report }: Job, { t }: Voice) {
  const sheet = report && sheetOf(report);
  const set: string[] = [];
  let [total, places] = [false, 0];
  for (const [place, { title, before, after }] of did) {
    const now = report && contentAt(report, place);
    if (!now || before === after) continue;
    if (place === sheet?.total?.place) total = now.text === after;
    else if (sheet && givenRows(sheet).some((row) => row.place === place)) {
      if (now.text === after) set.push(title);
    } else {
      const [earlier, kept] = [sentencesOf(before), sentencesOf(now.text)];
      const own = sentencesOf(after).filter((text) => !earlier.includes(text));
      if (own.every((text) => kept.includes(text))) places++;
    }
  }
  return {
    set,
    rest: [...(total ? [t("total")] : []), ...(places ? [t("sentences", { n: places })] : [])],
  };
}
/** The figures of the teams that the report gives otherwise than the logs, once it has corrected what it may. */
function differences({ report, logged, steps, over, request }: Job, { t }: Voice): string[] {
  const done = steps?.[KINDS.indexOf("figures")]?.status === "done";
  const sheet = report && sheetOf(report);
  if (!done || !logged || !sheet?.teams || request.suggest || (over && over !== "held")) return [];
  return sheet.rows.flatMap(({ name, text }) => {
    const log = logged.get(name);
    const value = wholeNumber(text);
    return log === undefined || value === undefined || value === log
      ? []
      : [t("unlike", { name, value: formatter.count(value), log: formatter.count(log) })];
  });
}
/** Everything it has to say once it is over. */
function closing(job: Job, sent: readonly Sent[], voice: Voice): string {
  const { over, report, to, request } = job;
  const waits = waitsOf(job);
  const { t, list } = voice;
  const { also = [], beyond, send } = request;
  const why = !over && report && obstacle(job, report, voice);
  const { set, rest } = standing(job, voice);
  const unlike = differences(job, voice);
  const did = set.length
    ? rest.length
      ? t("changedToo", { what: list(set), rest: list(rest) })
      : t("changed", { what: list(set) })
    : rest.length
      ? t("aligned", { rest: list(rest) })
      : undefined;
  const lost = report && !why && job.logged ? (wanted(job, report)?.lost ?? []) : [];
  const unlogged = report && !why && job.logged ? withoutLog(report, job.logged) : [];
  const words: string[] = [];
  if (over === "denied") words.push(t("noAccess"));
  else if (why) words.push(why);
  else if (did) {
    words.push(did);
    if (report && !waits.length) words.push(outcome(report, voice));
  } else if (!waits.length && !over) words.push(t(unlike.length ? "unchanged" : "logsMatch"));
  words.push(...unlike);
  if (over === "enough") words.push(t(did ? "enough" : "stopped"));
  if (over === "kept" && !did) words.push(t("kept"));
  if (over === "failed") words.push(t("stuck"));
  if (waits.length) words.push(t("jobWaits", { titles: list(waits.map((w) => `“${w}”`)) }));
  words.push(...lost.map((name) => t("absent", { name })));
  if (unlogged.length) words.push(t("noLog", { names: list(unlogged) }));
  if (report && !why && over !== "denied") words.push(...hint(report, voice));
  if (job.sent) {
    words.push(delivered(job.sent, voice, job.since));
  } else if (over === "held") words.push(t("held"));
  else if (to && over !== "enough") words.push(t(waits.length ? "sendAfter" : "notSent"));
  else if (send && !to) words.push(t("notSent"));
  words.push(...also.map((question) => reply(question, { sent, report }, voice)));
  if (beyond) words.push(t(beyond === "work" ? "beyond" : "unanswered"));
  if (job.asksWhom && !job.sent && !to) words.push(t("recipient"));
  return words.filter(Boolean).join(" ");
}
/** The teams of the report that no log knows. */
function withoutLog(report: Report, logged: ReadonlyMap<string, number>): string[] {
  const sheet = sheetOf(report);
  return sheet?.teams ? sheet.rows.map(({ name }) => name).filter((name) => !logged.has(name)) : [];
}

/** What it answers to the messages that came meanwhile, before it goes on. */
function answers(job: Job, sent: readonly Sent[], voice: Voice): string {
  const { t, list } = voice;
  const { report, to } = job;
  const words = job.unread.map((text) => {
    const request = requestOf(text);
    const { also = [] } = request;
    const more = also.map((question) => reply(question, { sent, report }, voice));
    const own = () => {
      if (isEnough(text)) return "";
      if (keepsBack(text)) return t("keepsBack");
      switch (request.kind) {
        case "correct": {
          const what = [...request.figures.named].map(([name, value]) =>
            t("set", { name, value: formatter.count(value) }),
          );
          return what.length ? t("takes", { what: list(what) }) : t("goesOn");
        }
        case "send":
          if (request.to && !nameOf(request.to)) return t("stranger", { to: request.to });
          return to ? t("goesTo", { to }) : t("goesOn");
        case "note":
          return t("noteLater");
        case "ask":
        case "sent":
          return reply(request, { sent, report }, voice) || t("goesOn");
        default:
          return t("oneAtATime");
      }
    };
    return [own(), ...more].filter(Boolean).join(" ");
  });
  return words.filter(Boolean).join(" ");
}

/** What it does next. It writes down where it stands before each step, and says at the end what came of it. */
export function step(job: Job, said: string, sent: readonly Sent[]): ScriptedStep {
  const voice = voices[languageOf(job.text) ?? languageOf(said) ?? "en"];
  const { t } = voice;
  const { steps, to, report } = job;
  const kinds = KINDS.filter((kind) => kind !== "send" || !!to || !!job.sent);
  const at = steps?.findIndex(({ status }) => status === "now") ?? -1;
  const say = answers(job, sent, voice);
  const act = (tool: string, input: Record<string, unknown>): ScriptedStep => ({
    waitMs: 400,
    ...(say && { say }),
    call: { tool, input: z.json().parse(input) },
  });
  const nameFor = (kind: Kind) =>
    kind === "send" ? t("stepSend", { to: to ?? job.sent?.to ?? "" }) : t(TITLES[kind]);
  const go = (now: number, all: readonly Kind[] = kinds) =>
    act(STEPS_TOOL, {
      steps: all.map((kind, i) => ({
        title: nameFor(kind),
        status: i < now ? "done" : i === now ? "now" : "todo",
      })),
    });
  /** Leaves out what it will not do any more. */
  const finish = (done: number) => go(done, kinds.slice(0, done));

  if (!steps) return go(0);
  if (!isOpen(job) && (!job.again || job.over)) {
    const words = [say, closing(job, sent, voice)].filter(Boolean);
    return { say: words.join(" "), waitMs: 400 };
  }
  if (job.over) return finish(Math.max(at, 0));
  const kind = kinds[at];
  if (kind === "logs") return job.logged ? go(1) : act("read_source", { source: TEAM_LOGS });
  // Somebody named another figure after the figures were done.
  if (kind !== "figures" && job.again) return go(1);
  if (!kind) return finish(kinds.length);
  if (kind === "figures" && job.changed) return go(2);
  if (kind === "summary" && job.changed) return waitsOf(job).length || !to ? finish(3) : go(3);
  if (kind === "send" && job.sent) return finish(4);
  if (!job.fresh || !report) return act("read_report", {});
  if (kind === "send") {
    if (unfit(report).length) return go(2);
    return act("send_report", { to, report: job.title, version: DRAFT });
  }
  if (obstacle(job, report, voice)) return finish(at);
  const changes =
    kind === "figures"
      ? figureChanges(job, report, voice)
      : job.request.suggest
        ? []
        : asChanges(unfit(report), voice, report);
  if (changes.length)
    return act(job.request.suggest ? "suggest_changes" : "edit_report", { changes });
  if (kind === "figures") return go(2);
  return waitsOf(job).length || !to ? finish(3) : go(3);
}
