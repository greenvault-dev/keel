import {
  type AnswerDecision,
  type AskLimits,
  checkDecision,
  type Question,
} from "@keel-kit/agent-contract";
import { fakeClock } from "@keel-kit/base/testing/clock";
import { sequentialIds } from "@keel-kit/base/testing/ids";
import {
  type Contract,
  defineContract,
  type RunOptions,
  runContract,
  type TestApi,
} from "@keel-kit/contract-kit";
import { composeVersionOf, createEventLog, createSink, type TypedBody } from "@keel-kit/event-log";
import { memoryLogStore } from "@keel-kit/event-log/testing/log-store";
import type * as form from "./form.ts";
import type * as ask from "./index.ts";
import type * as suspend from "./suspend.ts";

export interface AskSubject {
  ask: Pick<typeof ask, "parseAsk" | "refusalMessage" | "askRequest" | "answerForModel">;
  form: typeof form;
  suspend: typeof suspend;
}

const limits: AskLimits = {
  questions: 2,
  optionsMin: 2,
  optionsMax: 3,
  header: 8,
  question: 16,
  label: 6,
  preview: 8,
};
const options = [{ label: "Light", preview: "sample" }, { label: "Dark" }];
const raw = { question: "Theme?", options };
const q: Question = { prompt: "Theme?", id: "0", options, multiSelect: false, allowOther: true };
const decision: AnswerDecision = { kind: "answer", answers: { "0": { selected: ["Dark"] } } };
const input = { questions: [raw] };
const refusals = {
  not_an_object: null,
  no_questions: {},
  too_many_questions: { questions: [{}, {}, {}] },
  blank_question: { questions: [{}] },
  duplicate_question: { questions: [raw, raw] },
  too_few_options: { questions: [{ ...raw, options: [{}] }] },
  too_many_options: { questions: [{ ...raw, options: [{}, {}, {}, {}] }] },
  blank_label: { questions: [{ ...raw, options: [{}, {}] }] },
  duplicate_label: { questions: [{ ...raw, options: [{ label: "A" }, { label: "A" }] }] },
  too_long: { questions: [{ question: "Which theme would you prefer?" }] },
} satisfies Record<ask.AskFailure["kind"], unknown>;
const texts = {
  not_an_object: () => "object",
  no_questions: () => "empty",
  too_many_questions: () => "count",
  blank_question: () => "question",
  duplicate_question: () => "repeat",
  too_few_options: () => "few",
  too_many_options: () => "many",
  blank_label: () => "blank",
  duplicate_label: () => "duplicate",
  too_long: () => "length",
} satisfies ask.RefusalTexts;

export const askContract: Contract<AskSubject> = defineContract<AskSubject>("ask", [
  {
    name: "only the first refusal reaches the text provider",
    run({ ask: a }, ctx) {
      for (const [kind, value] of Object.entries(refusals)) {
        const parsed = a.parseAsk(value, limits);
        ctx.equal(parsed.ok ? null : parsed.error.kind, kind);
        if (!parsed.ok)
          ctx.equal(a.refusalMessage(parsed.error, texts), texts[parsed.error.kind]());
      }
    },
  },
  {
    name: "index ids, option previews and repeated prompt text",
    run({ ask: a }, ctx) {
      ctx.equal(a.parseAsk(input, limits), { ok: true, value: [q] });
      ctx.equal(
        a.answerForModel([q, { ...q, id: "1", multiSelect: true }], {
          kind: "answer",
          answers: { ...decision.answers, "1": { selected: ["Light"], other: "Blue" } },
        }),
        { "#1 Theme?": "Dark", "#2 Theme?": "Light, Blue" },
      );
    },
  },
  {
    name: "all submittable drafts yield valid decisions and replay",
    run({ ask: a, form: f }, ctx) {
      const qs = [q, { ...q, id: "1", multiSelect: true }];
      const request = a.askRequest("request", qs, { allowOther: true });
      ctx.equal(f.clampPage(90, qs.length), 1);
      ctx.equal(f.canSubmit(f.newForm(), qs), false);
      let checked = 0;
      for (const first of [0, 1, f.OTHER]) {
        const single = f.setOther(f.choose(f.newForm(), qs, q.id, first), q.id, "Blue");
        if (first !== f.OTHER) ctx.equal(single.page, 1);
        for (let mask = 0; mask < 8; mask++) {
          let draft = f.setOther(single, "1", "Green");
          for (const [i, n] of [0, 1, f.OTHER].entries())
            if (mask & (1 << i)) draft = f.choose(draft, qs, "1", n);
          if (!f.canSubmit(draft, qs)) continue;
          const d = f.toDecision(draft, qs);
          ctx.equal(checkDecision(request, d).ok, true);
          ctx.equal(f.toDecision(f.fromDecision(qs, d), qs), d);
          checked++;
        }
      }
      ctx.equal(checked, 21);
    },
  },
  {
    name: "the note waits for the write and a failed write is a tool error",
    async run({ suspend: s }, ctx) {
      const { tool, barrier } = await setup(s, (fn) => ctx.onCleanup(fn));
      const gate = Promise.withResolvers<void>();
      const entered = Promise.withResolvers<void>();
      const cancel = barrier.beforeWrite(async () => {
        entered.resolve();
        await gate.promise;
      });
      let done = false;
      const call = tool.run(input, { signal: ctx.signal }).then((r) => {
        done = true;
        return r;
      });
      await entered.promise;
      ctx.equal(done, false);
      gate.resolve();
      ctx.equal(await call, { content: "Wait for the answer." });
      cancel();
      ctx.onCleanup(
        barrier.beforeWrite(async () => {
          throw new Error("storage unavailable");
        }),
      );
      ctx.equal((await tool.run(input, { signal: ctx.signal })).isError, true);
    },
  },
  {
    name: "refold, supersede and close on the answering prompt",
    async run({ suspend: s }, ctx) {
      const { tool, rows, sinkFor } = await setup(s, (fn) => ctx.onCleanup(fn));
      await tool.run(input, { signal: ctx.signal });
      const first = await rows();
      ctx.equal(s.openAsks(first).size, 1);
      await tool.run(input, { signal: ctx.signal });
      const history = await rows();
      const open = s.openAsks([
        ...history,
        { seq: 3, v: 1, at: 1, body: { type: "other.note" } },
        { seq: 4, v: 0, at: 1, body: { type: "ask.closed", askId: "id-2" } },
      ]);
      ctx.equal(Array.from(open.keys()), ["id-2"]);
      const opts = { clientId: "send", actor: "reader", frame: JSON.stringify };
      for (const a of [{ selected: ["missing"] }, { selected: [], other: "Blue" }]) {
        ctx.equal(
          s.answerSend(open.get("id-2"), { kind: "answer", answers: { "0": a } }, opts).ok,
          false,
        );
      }
      ctx.equal(s.openAsks(await rows()).size, 1);
      const result = s.answerSend(open.get("id-2"), decision, opts);
      if (!result.ok) throw new Error(result.error.kind);
      const meta = result.value.send.meta;
      ctx.equal(meta, { askId: "id-2", askAnswer: decision, actor: "reader" });
      if (!meta) throw new Error("missing answer metadata");
      const close = s.askCloser({ sinkFor });
      const prompt = {
        type: "item_open",
        kind: "prompt",
        itemId: "prompt",
        clientId: "send",
        meta,
      } as const;
      await close("scope", [prompt, prompt]);
      const all = await rows();
      ctx.equal(all[2]?.body, {
        type: "ask.closed",
        askId: "id-2",
        how: "answered",
        decision,
        by: "person",
        actor: "reader",
      });
      ctx.equal(s.openAsks(all).size, 0);
    },
  },
]);

async function setup(s: typeof suspend, onCleanup: (fn: () => Promise<void>) => void) {
  const clock = fakeClock();
  const store = memoryLogStore<TypedBody>({ clock, versionOf: composeVersionOf(s.askEventTypes) });
  const page = { limit: 20, maxBytes: 100000 };
  const log = createEventLog({
    clock,
    reader: store,
    writer: store,
    maxQueued: 10,
    readPage: page,
  });
  await log.start();
  onCleanup(() => log.stop());
  const sinkFor = (key: string) => createSink<suspend.AskEventBody>(log, key);
  const tool = s.suspendingAskTool({
    name: "question",
    description: "Ask a question",
    note: "Wait for the answer.",
    limits,
    texts,
    ids: sequentialIds(),
    allowOther: false,
    keyOf: () => "scope",
    sinkFor,
  });
  return {
    tool,
    sinkFor,
    barrier: sinkFor("scope"),
    rows: async () => (await log.read("scope", 0, page)).entries,
  };
}
export function describeAskConformance(
  make: () => AskSubject | Promise<AskSubject>,
  api: TestApi,
  o?: RunOptions,
): void {
  runContract(askContract, make, api, o);
}
