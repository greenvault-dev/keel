// agent-contract/testing/model-step-meter (neutral): a ModelStepMeter that records every step and charge and
// can be told to refuse; it passes modelStepMeterContract.
import type { Json } from "@keel-kit/base";
import { err, ok } from "@keel-kit/result";
import { type ModelStep, type ModelStepMeter, StepMeterFailures } from "../messages.ts";
import type { Usage } from "../schemas.ts";

/** One admitted step: `charged` once afterResponse came, with its usage when it carried one. */
export interface MeteredStep {
  readonly ticket: string;
  readonly step: ModelStep;
  readonly charged: boolean;
  readonly usage?: Usage;
}

export interface FakeModelStepMeter extends ModelStepMeter {
  /** Admitted steps in order. */
  readonly steps: readonly MeteredStep[];
  /** Steps refused, in order. */
  readonly refusals: readonly ModelStep[];
  /** From now on refuse (true) or admit (false) every step. */
  refuse(on?: boolean): void;
}

/**
 * Tickets are `<key>:<turnId>:<step>` when the step's context carries a string `key`, else
 * `<turnId>:<step>`, with `#n` added when that name was already given. A second charge of a ticket and a
 * charge of an unknown ticket change nothing.
 */
export function fakeModelStepMeter(o?: { refuse?: boolean }): FakeModelStepMeter {
  let refusing = o?.refuse === true;
  const steps: MeteredStep[] = [];
  const refusals: ModelStep[] = [];
  const byTicket = new Map<string, number>();
  return {
    steps,
    refusals,
    refuse(on = true) {
      refusing = on;
    },
    beforeRequest(step) {
      if (refusing) {
        refusals.push(step);
        return Promise.resolve(
          err(StepMeterFailures.make("refused", `step ${step.step} of ${step.turnId} refused`)),
        );
      }
      const key: Json | undefined = step.context?.["key"];
      const base = `${typeof key === "string" ? `${key}:` : ""}${step.turnId}:${step.step}`;
      let ticket = base;
      for (let n = 2; byTicket.has(ticket); n += 1) ticket = `${base}#${n}`;
      byTicket.set(ticket, steps.length);
      steps.push({ ticket, step, charged: false });
      return Promise.resolve(ok({ ticket }));
    },
    afterResponse(ticket, usage) {
      const at = byTicket.get(ticket);
      const row = at === undefined ? undefined : steps[at];
      if (at !== undefined && row !== undefined && !row.charged)
        steps[at] = { ...row, charged: true, ...(usage === undefined ? {} : { usage }) };
      return Promise.resolve();
    },
  };
}
