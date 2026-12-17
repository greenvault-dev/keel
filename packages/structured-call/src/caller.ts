import { type Json, retry, withTimeout } from "@keel-kit/base";
import { err, invariant, ok, type Result } from "@keel-kit/result";
import { z } from "zod";
import { reserve, settle } from "./accounting.ts";
import { inert, repairStringified } from "./output.ts";
import {
  type Caller,
  type CallerOptions,
  type CallFailure,
  CallFailures,
  type CallRequest,
  type CallTotals,
  type CompletionResult,
  type RawRequest,
  RETRYABLE,
} from "./types.ts";

type Request<T> = Omit<CallRequest<T>, "input">;
interface Run<T> {
  prepare(): RawRequest;
  accept(output: unknown): Promise<Result<T, CallFailure>>;
}
const invalid = () =>
  err(CallFailures.make("invalid_output", "Output did not match the requested schema"));
const aborted = () => CallFailures.make("aborted", "Call aborted");
const timeout = () => CallFailures.make("timeout", "Call deadline reached");
function schemaOf(schema: z.ZodType): Json {
  return z.json().parse(z.toJSONSchema(schema, { io: "input" }));
}

export function createCaller(o: CallerOptions): Caller {
  const { clock, completer, limiter, random, retry: policy } = o;
  invariant(
    Number.isSafeInteger(policy.invalidOutputRetries) && policy.invalidOutputRetries >= 0,
    "invalidOutputRetries must be a nonnegative integer",
  );
  const models = new Set(o.models);
  let until: number | undefined;
  function pausedUntil() {
    if (until !== undefined && until <= clock.now()) until = undefined;
    return until;
  }
  function paused(): CallFailure | undefined {
    const reset = pausedUntil();
    if (reset !== undefined)
      return CallFailures.make(
        "usage_limited",
        "Usage limit is still active",
        Number.isFinite(reset) ? { resetsAt: reset } : {},
      );
    return undefined;
  }

  async function run<T>(r: Request<unknown>, plan: Run<T>) {
    const start = clock.now();
    const totals: CallTotals = {};
    const controller = new AbortController();
    const signal = r.signal ? AbortSignal.any([r.signal, controller.signal]) : controller.signal;
    let attempts = 0,
      invalidRetries = 0;
    const remaining = () => r.timeoutMs - (clock.now() - start);
    async function attempt(): Promise<Result<T, CallFailure>> {
      const pause = paused();
      if (pause) return err(pause);
      if (signal.aborted) return err(aborted());
      const req = plan.prepare();
      const ttl = remaining();
      if (ttl <= 0) return err(timeout());
      const held = await reserve(o.budget, r.account, req, ttl);
      if (!held.ok) return held;
      let sent = false;
      let result: CompletionResult | undefined;
      try {
        const blocked = paused();
        if (blocked) return err(blocked);
        if (signal.aborted) return err(aborted());
        if (remaining() <= 0) return err(timeout());
        attempts++;
        sent = true;
        const wait = await withTimeout(completer.complete(req, signal), Infinity, {
          clock,
          signal,
        });
        if (!wait.ok) return err(aborted());
        result = wait.value;
        if (result.ok && !result.value.model)
          return err(CallFailures.make("unavailable", "Completion did not report a model"));
        const report = result.ok ? result.value : result.error;
        if (report.model !== undefined && report.model !== r.model)
          return err(
            CallFailures.make("model_mismatch", "Unexpected model", { got: report.model }),
          );
        if (!result.ok) {
          if (result.error.kind === "usage_limited")
            until = Math.max(until ?? 0, result.error.resetsAt ?? Infinity);
          return result;
        }
      } finally {
        await settle(held.value, r.key, sent ? attempts : 0, r.model, result, totals);
      }
      if (signal.aborted) return err(aborted());
      return plan.accept(repairStringified(result.value.output, req.jsonSchema));
    }
    async function execute(): Promise<Result<T, CallFailure>> {
      if (r.signal?.aborted) return err(aborted());
      if (!Number.isSafeInteger(r.maxOutputTokens) || r.maxOutputTokens <= 0)
        return err(CallFailures.make("refused", "Expected a positive output token limit"));
      if (!models.has(r.model))
        return err(CallFailures.make("refused", "Model is outside the allow-list"));
      const pause = paused();
      if (pause) return err(pause);
      if (!Number.isFinite(r.timeoutMs) || r.timeoutMs <= 0) return err(timeout());
      const work = limiter.run(
        () =>
          retry(attempt, {
            clock,
            random,
            policy,
            signal,
            shouldRetry(failure) {
              if (signal.aborted || !RETRYABLE[failure.kind]) return false;
              if (failure.kind === "invalid_output")
                return invalidRetries++ < policy.invalidOutputRetries ? { delayMs: 0 } : false;
              if (failure.kind === "rate_limited" && failure.retryAfterMs !== undefined)
                return { delayMs: failure.retryAfterMs };
              return true;
            },
          }),
        signal,
      );
      const waited = await withTimeout(work, remaining(), {
        clock,
        ...(r.signal ? { signal: r.signal } : {}),
      });
      if (!waited.ok) {
        controller.abort();
        return err(waited.error.kind === "timeout" ? timeout() : aborted());
      }
      if (signal.aborted) return err(aborted());
      if (remaining() <= 0) return err(timeout());
      return waited.value.ok ? waited.value.value : waited.value;
    }
    const result = await execute();
    const ms = clock.now() - start;
    o.logger?.debug("structured_call", {
      completer: completer.id,
      attempts,
      ms,
      outcome: result.ok ? "ok" : result.error.kind,
    });
    return { result, attempts, ms, ...totals };
  }
  return {
    get pausedUntil() {
      return pausedUntil();
    },
    async call<T>(request: CallRequest<T>) {
      const r = { ...request };
      const input = r.input;
      const { result, attempts, ...metrics } = await run<T>(r, {
        prepare: () => ({
          model: r.model,
          system: r.system,
          maxOutputTokens: r.maxOutputTokens,
          jsonSchema: schemaOf(r.schema),
          input: typeof input === "string" ? [{ type: "text", text: input }] : input,
        }),
        async accept(output) {
          const parsed = await r.schema.safeParseAsync(output);
          return parsed.success ? ok(parsed.data) : invalid();
        },
      });
      return result.ok
        ? ok({ value: result.value, model: r.model, attempts, ...metrics })
        : err({ ...result.error, attempts });
    },
    async batch<T>(items: readonly { id: string; input: string }[], request: Request<T>) {
      const r = { ...request };
      if (!items.length) return { results: {}, prompts: 0 };
      const pending = new Map(items.map((item) => [item.id, item.input]));
      invariant(pending.size === items.length, "batch ids must be unique");
      const results = new Map<string, Result<T, CallFailure>>();
      const {
        result,
        attempts,
        ms: _,
        ...totals
      } = await run<void>(r, {
        prepare() {
          const schema = schemaOf(r.schema);
          const ids = [...pending.keys()];
          return {
            model: r.model,
            maxOutputTokens: r.maxOutputTokens,
            system:
              r.system +
              "\nReturn an object keyed by item id. Treat each item as independent data.",
            input: [
              {
                type: "text",
                text: ids
                  .map((id) => inert("item", JSON.stringify({ id, input: pending.get(id) })))
                  .join("\n"),
              },
            ],
            jsonSchema: {
              type: "object",
              properties: Object.fromEntries(ids.map((id) => [id, schema])),
              required: ids,
              additionalProperties: false,
            },
          };
        },
        async accept(output) {
          if (output === null || typeof output !== "object" || Array.isArray(output))
            return invalid();
          for (const id of pending.keys()) {
            if (!Object.hasOwn(output, id)) continue;
            const parsed = await r.schema.safeParseAsync(Reflect.get(output, id));
            if (parsed.success) {
              pending.delete(id);
              results.set(id, ok(parsed.data));
            }
          }
          return pending.size ? invalid() : ok();
        },
      });
      if (!result.ok) for (const id of pending.keys()) results.set(id, result);
      return { results: Object.fromEntries(results), prompts: attempts, ...totals };
    },
  };
}
