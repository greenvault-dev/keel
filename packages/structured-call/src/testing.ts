import {
  type CaseContext,
  type Contract,
  defineContract,
  type RunOptions,
  runContract,
  type TestApi,
} from "@keel-kit/contract-kit";
import { agentCompleter, type TurnRunner } from "./agent.ts";
import type { Completer, RawRequest } from "./types.ts";

const request: RawRequest = {
  model: "fixture",
  system: "Answer as JSON.",
  input: [{ type: "text", text: "Return a count of one." }],
  jsonSchema: { type: "object", properties: { count: { type: "integer" } }, required: ["count"] },
  maxOutputTokens: 64,
};

export type CompleterFactory = (
  scenario: "success" | "auth" | "abort",
) => Completer | Promise<Completer>;
export const completerContract: Contract<CompleterFactory> = defineContract<CompleterFactory>(
  "completer",
  [
    {
      name: "reports the model, output and usage",
      async run(make, ctx) {
        const c = await make("success");
        const result = await c.complete(request, ctx.signal);
        ctx.equal(result.ok && result.value.output, { count: 1 });
        ctx.equal(result.ok && result.value.model, "reported");
        ctx.equal(result.ok && result.value.usage?.outputTokens, 2);
      },
    },
    {
      name: "reports authentication failure",
      async run(make, ctx) {
        const c = await make("auth");
        const result = await c.complete(request, ctx.signal);
        ctx.equal(!result.ok && result.error.kind, "auth");
      },
    },
    {
      name: "honours an already aborted signal",
      async run(make, ctx) {
        const c = await make("abort");
        const result = await c.complete(request, AbortSignal.abort());
        ctx.equal(!result.ok && result.error.kind, "aborted");
      },
    },
  ],
);

export function describeCompleterConformance(
  make: () => CompleterFactory | Promise<CompleterFactory>,
  api: TestApi,
  o?: RunOptions,
): void {
  runContract(completerContract, make, api, o);
}

export interface TurnRunnerSubject {
  runner: TurnRunner;
  /** Drain pending work through turn start. Leave the interrupt scenario open. */
  advance(): Promise<void>;
}
export type TurnRunnerFactory = (
  scenario: "failure" | "interrupt" | "completed",
) => TurnRunnerSubject | Promise<TurnRunnerSubject>;
export const turnRunnerContract: Contract<TurnRunnerFactory> = defineContract<TurnRunnerFactory>(
  "turn-runner",
  [
    {
      name: "a failed turn reports overload through the agent completer",
      async run(make, ctx) {
        const s = await make("failure");
        const work = agentCompleter(s).complete(request, ctx.signal);
        await s.advance();
        const result = await work;
        ctx.equal(!result.ok && result.error.kind, "overloaded");
      },
    },
    ...(["completed", "interrupt"] as const).map((scenario) => ({
      name:
        scenario === "completed"
          ? "waits for the completed turn"
          : "interrupts a running turn on abort",
      async run(make: TurnRunnerFactory, ctx: CaseContext) {
        const s = await make(scenario);
        const control = new AbortController();
        ctx.onCleanup(() => control.abort());
        const work = s.runner
          .run({
            model: request.model,
            system: request.system,
            content: request.input,
            signal: control.signal,
          })
          .then(({ bodies }) => bodies.find((b) => b.type === "turn_ended")?.outcome);
        await s.advance();
        if (scenario === "interrupt") {
          control.abort();
          await s.advance();
        }
        ctx.equal(await work, scenario === "completed" ? "completed" : "interrupted");
      },
    })),
  ],
);
export function describeTurnRunnerConformance(
  make: () => TurnRunnerFactory | Promise<TurnRunnerFactory>,
  api: TestApi,
  o?: RunOptions,
): void {
  runContract(turnRunnerContract, make, api, o);
}
