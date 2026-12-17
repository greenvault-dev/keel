import type { Part, Usage } from "@keel-kit/agent-contract";
import type { BackoffPolicy, Clock, Json, Limiter, Random } from "@keel-kit/base";
import type { Logger } from "@keel-kit/log";
import type { Budget, Money, PriceEntry } from "@keel-kit/model-budget";
import { defineFailures, type FailureOf, type Failures, type Result } from "@keel-kit/result";
import { z } from "zod";

export const CallFailures: Failures<{
  timeout: {};
  rate_limited: { retryAfterMs?: number };
  usage_limited: { resetsAt?: number };
  overloaded: {};
  truncated: {};
  invalid_output: {};
  refused: {};
  model_mismatch: { got: string };
  auth: {};
  budget_exhausted: {};
  busy: {};
  aborted: {};
  unavailable: {};
  error: {};
}> = defineFailures({
  timeout: z.object({}),
  rate_limited: z.object({ retryAfterMs: z.number().nonnegative().exactOptional() }),
  usage_limited: z.object({ resetsAt: z.number().exactOptional() }),
  overloaded: z.object({}),
  truncated: z.object({}),
  invalid_output: z.object({}),
  refused: z.object({}),
  model_mismatch: z.object({ got: z.string() }),
  auth: z.object({}),
  budget_exhausted: z.object({}),
  busy: z.object({}),
  aborted: z.object({}),
  unavailable: z.object({}),
  error: z.object({}),
});
export type CallFailure = FailureOf<typeof CallFailures>;
export const RETRYABLE: Readonly<Record<CallFailure["kind"], boolean>> = {
  timeout: false,
  rate_limited: true,
  usage_limited: false,
  overloaded: true,
  truncated: false,
  invalid_output: true,
  refused: false,
  model_mismatch: false,
  auth: false,
  budget_exhausted: false,
  busy: false,
  aborted: false,
  unavailable: false,
  error: true,
};

export interface RawRequest {
  model: string;
  system: string;
  input: Part[];
  jsonSchema: Json;
  maxOutputTokens: number;
}

export interface Completion {
  output: unknown;
  model: string;
  usage?: Usage;
  costUsd?: number;
}
export type CompletionResult = Result<
  Completion,
  CallFailure & { usage?: Usage; costUsd?: number; model?: string }
>;
export interface Completer {
  readonly id: string;
  readonly structured: "native" | "text";
  complete(r: RawRequest, signal: AbortSignal): Promise<CompletionResult>;
}

export interface CallRequest<T> {
  schema: z.ZodType<T>;
  system: string;
  input: string | Part[];
  model: string;
  maxOutputTokens: number;
  timeoutMs: number;
  key?: string;
  account?: string;
  signal?: AbortSignal;
}

export interface CallTotals {
  usage?: Usage;
  cost?: Money;
}
export interface CallValue<T> extends CallTotals {
  value: T;
  model: string;
  attempts: number;
  ms: number;
}
export interface CallerOptions {
  completer: Completer;
  limiter: Limiter;
  retry: BackoffPolicy & { invalidOutputRetries: number };
  clock: Clock;
  random: Random;
  models: readonly string[];
  budget?: {
    budget: Budget;
    /** Prices in USD. */
    price(model: string): PriceEntry | undefined;
    charsPerToken: number;
    imageTokens: number;
  };
  logger?: Logger;
}
export interface BatchValue<T> extends CallTotals {
  results: Record<string, Result<T, CallFailure>>;
  prompts: number;
}
export interface Caller {
  call<T>(r: CallRequest<T>): Promise<Result<CallValue<T>, CallFailure & { attempts: number }>>;
  batch<T>(
    items: readonly { id: string; input: string }[],
    r: Omit<CallRequest<T>, "input">,
  ): Promise<BatchValue<T>>;
  readonly pausedUntil: number | undefined;
}
