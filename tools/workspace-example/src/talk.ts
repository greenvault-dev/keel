// What stands in the conversation that a model would get: the requests that wait for an answer, what the tools did for
// them, and a longer job with where it stands. Nothing else is remembered between two steps.
import type { ScriptedTurn } from "@keel-kit/agent-contract/testing/messages-client";
import { z } from "zod";
import {
  anew,
  begin,
  type Call,
  called,
  heard,
  isOpen,
  type Job,
  resulted,
  wasCut,
} from "./job.ts";
import { nameOf } from "./people.ts";
import { isGoOn, keepsBack, type Pending, type Request, requestOf } from "./request.ts";
import { voices } from "./sentences.ts";
import { insteadOf, type Sent, SentSchema, slideTools, WAITS, workbookTools } from "./tools.ts";

/** A request that has no answer yet. */
export interface Open {
  text: string;
  /** What the assistant had said when it was written. */
  said: string;
  request: Request;
  calls: Call[];
  /** The report was not sent, because a newer message comes first. */
  waits?: true;
}
export interface Talk {
  said: string;
  sent: Sent[];
  open: Open[];
  job: Job | undefined;
  /** The last message came in place of a job that was cut off. */
  parked: boolean;
}

const BlockSchema = z.union([
  z.object({ type: z.literal("text"), text: z.string() }),
  z.object({ type: z.literal("tool_use"), id: z.string(), name: z.string(), input: z.unknown() }),
  z.object({
    type: z.literal("tool_result"),
    tool_use_id: z.string(),
    is_error: z.boolean().optional(),
    content: z.string(),
  }),
]);
const MessageSchema = z.object({
  role: z.string(),
  content: z.union([
    z.array(z.unknown()),
    z.string().transform((text): unknown[] => [{ type: "text", text }]),
  ]),
});

/** What the assistant asked back with its last words. */
export function pending(said: string): Pending {
  for (const { t } of Object.values(voices)) {
    if (said.endsWith(t("recipient"))) return "recipient";
    if (said.endsWith(t("mayDraft"))) return "draft";
    if (said.endsWith(t("whichSource"))) return "source";
    if (said.endsWith(t("whichNote"))) return "note";
    if (said.endsWith(t("mayFix"))) return "unfit";
  }
  return undefined;
}

type Check = Extract<Request, { kind: "check" }>;
type Order = Extract<Request, { kind: "send" }> | Check;
/** An answer such as “Mira” or “Send it as it is” completes what was asked for before. */
function completed(request: Request, said: string, before: Order | undefined): Request {
  if (request.kind !== "send" || !before || !pending(said)) return request;
  if (before.kind === "check") return { ...before, to: request.to };
  const { to = before.to, revision = before.revision } = request;
  return { ...request, to, revision };
}
/** Whether a check can begin. One that is to be sent needs somebody to send it to. */
export const isReady = ({ send, to = "" }: Check): boolean => !send || nameOf(to) !== undefined;

/** Between the answers to several requests in one message. */
export const ANSWERS = "\n\n";

/** Whether this chat can hand a job to a task of its own. */
export const mayStart = ({ request: { tools = [] } }: ScriptedTurn): boolean =>
  tools.some(({ name }) => name.endsWith("start_task"));

export function talkOf(turn: ScriptedTurn, specialized = false): Talk {
  const { prompt, results, request } = turn;
  const { messages, system } = request;
  const handsOver = mayStart(turn);
  const talk: Talk = { said: "", sent: [], open: [], job: undefined, parked: false };
  const calls = new Map<string, { call: Call; job: Job | undefined }>();
  let order: Order | undefined;
  /** A job that something else came in between of. It goes on when somebody says so. */
  let parked: Job | undefined;
  /** A check in this chat is a job. One in the background is handed over like any other request. */
  function take() {
    const [first] = talk.open;
    if (talk.job || first?.request.kind !== "check") return;
    if (!isReady(first.request) || (first.request.background && handsOver)) return;
    talk.open.shift();
    talk.job = begin(first.request, first.text);
    for (const { text } of talk.open.splice(0)) heard(talk.job, text);
  }
  function write(text: string) {
    const { said, open } = talk;
    if (isGoOn(text)) {
      const [first] = open;
      if (first) {
        // What was read before is old by now. What was done stays done.
        const kept = first.calls.filter(({ result }) => result && !wasCut(result.text));
        first.calls = kept.some(
          ({ tool }) =>
            tool !== "read_report" && tool !== workbookTools.read && tool !== slideTools.read,
        )
          ? kept
          : [];
        return;
      }
      if (talk.job) {
        heard(talk.job, text);
        return;
      }
      if (parked) {
        // Much may have changed since, so it looks at everything again. What is right already stays.
        talk.job = anew(parked);
        parked = undefined;
        return;
      }
    }
    // Workbooks and slides have their own requests and never start report jobs.
    const asked: Request = specialized
      ? { kind: "unknown" }
      : completed(requestOf(text, pending(said)), said, order);
    order = asked.kind === "send" || asked.kind === "check" ? asked : undefined;
    if (talk.job && (asked.kind !== "check" || !isReady(asked))) {
      heard(talk.job, text);
      return;
    }
    talk.job = undefined;
    const last = open.findIndex(({ waits }) => waits);
    // What waits to be sent goes out after this one, unless it is about the same thing.
    const replaces = last >= 0 && (asked.kind === "send" || keepsBack(text));
    open.splice(last < 0 ? open.length : last, replaces ? 1 : 0, {
      text,
      said,
      // “Don’t send it” by itself is an answer to the question.
      request: replaces && asked.kind === "unknown" ? { kind: "no" } : asked,
      calls: [],
    });
    take();
  }
  function answer(blocks: readonly z.infer<typeof BlockSchema>[]) {
    const words = blocks.find((block) => block.type === "text")?.text;
    if (words) talk.said = words;
    const uses = blocks.filter((block) => block.type === "tool_use");
    if (talk.job) talk.job.unread = [];
    else if (words) talk.open.splice(0, words.split(ANSWERS).length);
    take();
    for (const { id, name, input } of uses) {
      const call: Call = { tool: name.split("__").at(-1) ?? name, input };
      calls.set(id, { call, job: talk.job });
      if (talk.job) called(talk.job, call);
      else talk.open[0]?.calls.push(call);
    }
    if (uses.length) return;
    // An answer without a step was the last word on everything before it.
    if (talk.job && isOpen(talk.job)) parked = talk.job;
    talk.job = undefined;
    talk.open = [];
  }

  const instead = insteadOf(system ?? "");
  const texts: string[] = [];
  const all = messages.map((message) => {
    const { role, content } = MessageSchema.parse(message);
    const blocks = content.flatMap((block) => BlockSchema.safeParse(block).data ?? []);
    if (role === "user")
      for (const block of blocks) if (block.type === "text") texts.push(block.text);
    return { role, blocks };
  });
  const boundary = instead === undefined ? -1 : texts.lastIndexOf(instead);
  let count = 0;
  for (const { role, blocks } of all) {
    if (role === "assistant") {
      answer(blocks);
      continue;
    }
    for (const block of blocks) {
      if (block.type === "tool_result") {
        const made = calls.get(block.tool_use_id);
        if (!made) continue;
        const { call, job } = made;
        call.result = { text: block.content, failed: block.is_error === true };
        const sent = !call.result.failed && call.tool === "send_report";
        if (sent) talk.sent.push(SentSchema.parse(JSON.parse(block.content)));
        if (job) resulted(job, call);
        else if (call.result.text === WAITS) {
          const item = talk.open.find((open) => open.calls.includes(call));
          if (item) Object.assign(item, { calls: [], waits: true });
        }
      } else if (block.type === "text") {
        if (count++ === boundary) {
          parked = talk.job ?? parked;
          talk.job = undefined;
          if (!isGoOn(block.text)) talk.open = [];
        }
        write(block.text);
      }
    }
  }
  talk.parked = boundary >= 0 && !talk.job && !!parked && isOpen(parked);
  // A caller may bring the last request alone, without the conversation.
  if (!messages.length)
    talk.open.push({
      text: prompt,
      said: "",
      request: specialized ? { kind: "unknown" } : requestOf(prompt),
      calls: results.map((result, i) => ({ tool: i ? "" : "read_report", input: {}, result })),
    });
  return talk;
}
