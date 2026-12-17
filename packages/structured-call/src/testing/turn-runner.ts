import type { AgentEventBody } from "@keel-kit/agent-contract";
import { invariant } from "@keel-kit/result";
import type { TurnRunner } from "../runner.ts";

export interface ScriptedTurnRunner extends TurnRunner {
  readonly requests: readonly Parameters<TurnRunner["run"]>[0][];
}
/** Replay one event list per turn. With untilAbort, interrupt the last started turn on cancellation. */
export function scriptedTurnRunner(
  turns: readonly { bodies: readonly AgentEventBody[]; untilAbort?: boolean }[],
): ScriptedTurnRunner {
  const requests: Parameters<TurnRunner["run"]>[0][] = [];
  return {
    requests,
    async run(request) {
      const turn = turns[requests.length];
      invariant(turn !== undefined, "No scripted turn left");
      requests.push(request);
      const bodies = [...turn.bodies];
      if (turn.untilAbort) {
        const started = bodies.findLast((b) => b.type === "turn_started");
        invariant(started && !bodies.some((b) => b.type === "turn_ended"), "Expected an open turn");
        if (!request.signal.aborted)
          await new Promise<void>((resolve) =>
            request.signal.addEventListener("abort", () => resolve(), { once: true }),
          );
        bodies.push({ type: "turn_ended", turnId: started.turnId, outcome: "interrupted" });
      }
      return { bodies };
    },
  };
}
