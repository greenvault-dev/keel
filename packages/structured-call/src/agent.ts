import { agentEventTypes } from "@keel-kit/agent-contract";
import { applyEvents, emptyTranscript } from "@keel-kit/agent-contract/transcript";
import { err, ok } from "@keel-kit/result";
import type { TurnRunner } from "./runner.ts";
import { type CallFailure, CallFailures, type Completer } from "./types.ts";

export {
  type IsolatedRunnerOptions,
  isolatedRunner,
  isolatedSpec,
  type TurnRunner,
} from "./runner.ts";

/** Only classify backend failures. Assistant text is never a control signal. */
export function classifyFailureText(text: string): CallFailure {
  if (
    /usage[ _-]limit|quota|spending limit|credit balance|weekly limit|session limit/i.test(text)
  ) {
    const reset =
      /resets?(?:[ _-]?at)?[\s:=]+(\d{4}-\d\d-\d\dT[\d:.]+(?:Z|[+-]\d\d:\d\d)|\d+)/i.exec(
        text,
      )?.[1];
    const resetsAt = reset?.includes("T") ? Date.parse(reset) : Number(reset);
    return CallFailures.make("usage_limited", text, Number.isFinite(resetsAt) ? { resetsAt } : {});
  }
  if (/rate[ _-]?limit|too many requests|\b429\b/i.test(text)) {
    const retry = /retry[ _-]?after[\s:=]+(\d+(?:\.\d+)?)\s*(ms)?/i.exec(text);
    const retryAfterMs = Number(retry?.[1]) * (retry?.[2] ? 1 : 1000);
    return CallFailures.make(
      "rate_limited",
      text,
      Number.isFinite(retryAfterMs) ? { retryAfterMs } : {},
    );
  }
  if (/overload|\b(503|529)\b/i.test(text)) return CallFailures.make("overloaded", text);
  if (
    /unauthori[sz]ed|auth(?:entication)?[ _-](required|failed|error)|invalid .*key|\b(401|403)\b/i.test(
      text,
    )
  )
    return CallFailures.make("auth", text);
  if (/max[ _-]?(output[ _-]?)?tokens|truncated|token limit/i.test(text))
    return CallFailures.make("truncated", text);
  if (/time[ _-]?out|timed out|deadline/i.test(text)) return CallFailures.make("timeout", text);
  if (/aborted|interrupted|cancelled/i.test(text)) return CallFailures.make("aborted", text);
  if (/refus|safety|content filter/i.test(text)) return CallFailures.make("refused", text);
  return CallFailures.make("error", text);
}

export function agentCompleter({ runner }: { runner: TurnRunner }): Completer {
  return {
    id: "agent",
    structured: "text",
    async complete(r, signal) {
      if (signal.aborted) return err(CallFailures.make("aborted", "Turn aborted"));
      const system =
        r.system +
        "\nReturn only JSON matching this schema within " +
        r.maxOutputTokens +
        " tokens.\n" +
        JSON.stringify(r.jsonSchema);
      const { bodies, failure } = await runner.run({
        system,
        content: r.input,
        model: r.model,
        signal,
      });
      const end = bodies.find((b) => b.type === "turn_ended");
      const metrics = {
        ...(end?.usage ? { usage: end.usage } : {}),
        ...(end?.costUsd !== undefined ? { costUsd: end.costUsd } : {}),
      };
      const fail = (f: CallFailure) => err({ ...f, ...metrics });
      if (failure) return fail(failure);
      if (signal.aborted || end?.outcome === "interrupted")
        return fail(CallFailures.make("aborted", "Turn interrupted"));
      if (!end) {
        const exit = bodies.find((b) => b.type === "session_exited");
        return fail(
          CallFailures.make(
            exit?.reason === "auth_required" ? "auth" : "unavailable",
            exit?.message ?? "No completed turn",
          ),
        );
      }
      if (end.outcome === "failed") {
        const classified = classifyFailureText(end.error ?? "Turn failed");
        const notice = bodies.findLast(
          (b) => b.type === "notice" && b.notice.kind === "rate_limited",
        );
        if (
          notice?.type === "notice" &&
          (classified.kind === "rate_limited" || classified.kind === "error")
        ) {
          const retryAfterMs = notice.notice.retryAfterMs;
          if (retryAfterMs === undefined && classified.kind === "rate_limited")
            return fail(classified);
          return fail(
            CallFailures.make(
              "rate_limited",
              classified.message,
              retryAfterMs === undefined ? {} : { retryAfterMs },
            ),
          );
        }
        return fail(classified);
      }
      const transcript = applyEvents(
        emptyTranscript(),
        bodies
          .slice(0, bodies.indexOf(end) + 1)
          .map((body, i) => ({ seq: i + 1, v: agentEventTypes.version, at: 0, body })),
      );
      const model = transcript.settings.model;
      if (!model) return fail(CallFailures.make("unavailable", "Turn reported no model"));
      const text = [...transcript.items.values()]
        .filter(
          (item) =>
            item.kind === "text" &&
            item.parentId === undefined &&
            (item.turnId === undefined || item.turnId === end.turnId),
        )
        .map((item) => item.text)
        .join("")
        .trim();
      try {
        const output: unknown = JSON.parse(text);
        return ok({ output, model, ...metrics });
      } catch {
        return err({
          ...CallFailures.make("invalid_output", "Expected a JSON answer"),
          ...metrics,
          model,
        });
      }
    },
  };
}
