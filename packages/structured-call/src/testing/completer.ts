import { err, invariant } from "@keel-kit/result";
import { CallFailures, type Completer, type CompletionResult, type RawRequest } from "../types.ts";

export type ScriptedOutcome = CompletionResult | Completer["complete"];
export interface ScriptedCompleter extends Completer {
  readonly requests: readonly RawRequest[];
  readonly signals: readonly AbortSignal[];
}

/** One outcome per request. A function can inspect the signal or hold the call open. */
export function scriptedCompleter(
  outcomes: readonly ScriptedOutcome[],
  o?: Partial<Pick<Completer, "id" | "structured">>,
): ScriptedCompleter {
  const requests: RawRequest[] = [],
    signals: AbortSignal[] = [];
  return {
    id: o?.id ?? "scripted",
    structured: o?.structured ?? "native",
    requests,
    signals,
    async complete(request, signal) {
      if (signal.aborted) return err(CallFailures.make("aborted", "Call aborted"));
      const item = outcomes[requests.length];
      invariant(item !== undefined, "No scripted completion left");
      requests.push(request);
      signals.push(signal);
      return typeof item === "function" ? item(request, signal) : item;
    },
  };
}
