// modelStepMeterContract: tickets, charges and refusals, for any ModelStepMeter.
import { type Contract, defineContract } from "@keel-kit/contract-kit";
import type { Result } from "@keel-kit/result";
import {
  type MessagesRequest,
  type ModelStep,
  type ModelStepMeter,
  type StepMeterFailure,
  StepMeterFailures,
} from "../messages.ts";
import { check, settles, show } from "./support.ts";

/** A meter with room for a few small steps, and a way to make its budget refuse every later step. */
export interface ModelStepMeterSubject {
  readonly meter: ModelStepMeter;
  /** Exhausts what the meter charges against; every later beforeRequest must refuse. */
  exhaust(): void | Promise<void>;
  /**
   * What the meter has charged so far, in its own unit. With it the contract checks that a repeated charge
   * of a ticket and a charge of an unknown ticket book nothing; without it, only that they resolve.
   */
  spent?(): number | Promise<number>;
}

/** A small conformance request: one short user message. */
export const METER_REQUEST: MessagesRequest = {
  model: "conformance-model",
  messages: [{ role: "user", content: "conformance" }],
  maxTokens: 16,
};
const step = (turnId: string, n: number): ModelStep => ({
  turnId,
  step: n,
  context: { key: "conformance-key" },
  request: METER_REQUEST,
});

async function admit(meter: ModelStepMeter, s: ModelStep): Promise<string> {
  const r = await settles("beforeRequest", () => meter.beforeRequest(s));
  check(r.ok, `step ${s.turnId}/${s.step} was refused: ${show(r.ok ? undefined : r.error)}`);
  check(typeof r.value.ticket === "string" && r.value.ticket !== "", "the ticket is empty");
  return r.value.ticket;
}

const usage = { inputTokens: 10, outputTokens: 2 };

export const modelStepMeterContract: Contract<ModelStepMeterSubject> = defineContract(
  "model-step-meter",
  [
    {
      name: "tickets are distinct per step",
      run: async (s) => {
        const a = await admit(s.meter, step("conformance-turn-1", 1));
        const b = await admit(s.meter, step("conformance-turn-1", 2));
        const c = await admit(s.meter, step("conformance-turn-2", 1));
        check(new Set([a, b, c]).size === 3, `tickets repeat: ${show([a, b, c])}`);
        for (const t of [a, b, c])
          await settles("afterResponse", () => s.meter.afterResponse(t, usage));
      },
    },
    {
      name: "a charge with or without usage resolves",
      run: async (s) => {
        const a = await admit(s.meter, step("conformance-turn-3", 1));
        await settles("afterResponse with usage", () => s.meter.afterResponse(a, usage));
        const b = await admit(s.meter, step("conformance-turn-3", 2));
        await settles("afterResponse without usage", () => s.meter.afterResponse(b));
      },
    },
    {
      name: "a repeated or unknown charge is harmless",
      run: async (s) => {
        const spent = async (): Promise<number | undefined> =>
          s.spent === undefined ? undefined : await settles("spent", () => s.spent?.());
        const a = await admit(s.meter, step("conformance-turn-4", 1));
        await settles("afterResponse", () => s.meter.afterResponse(a, usage));
        const once = await spent();
        await settles("a second afterResponse", () => s.meter.afterResponse(a, usage));
        const twice = await spent();
        check(once === twice, `a second charge of one ticket booked again: ${once} -> ${twice}`);
        await settles("afterResponse of an unknown ticket", () =>
          s.meter.afterResponse("conformance-unknown-ticket", usage),
        );
        const unknown = await spent();
        check(once === unknown, `a charge of an unknown ticket booked: ${once} -> ${unknown}`);
        await admit(s.meter, step("conformance-turn-4", 2));
      },
    },
    {
      name: "an exhausted budget refuses the next step",
      run: async (s) => {
        const a = await admit(s.meter, step("conformance-turn-5", 1));
        await settles("afterResponse", () => s.meter.afterResponse(a, usage));
        await settles("exhaust", () => s.exhaust());
        const r: Result<{ ticket: string }, StepMeterFailure> = await settles("beforeRequest", () =>
          s.meter.beforeRequest(step("conformance-turn-5", 2)),
        );
        check(!r.ok, "a step after the budget was exhausted was admitted");
        check(
          StepMeterFailures.is(r.error),
          `the refusal is not a StepMeterFailures kind: ${show(r.error)}`,
        );
        check(
          r.error.kind === "refused" && r.error.message !== "",
          "the refusal needs kind refused and a message",
        );
      },
    },
  ],
);
