import { type Usage, UsageSchema } from "@keel-kit/agent-contract";
import {
  MessagesFailures as F,
  type MessagesChunk,
  MessagesChunkSchema,
  type MessagesClient,
  type MessagesFailure,
  type MessagesRequest,
} from "@keel-kit/agent-contract/messages";
import {
  type BackoffPolicy,
  type Clock,
  type FetchLike,
  type Json,
  type Limiter,
  type Random,
  retry,
} from "@keel-kit/base";
import type { Logger } from "@keel-kit/log";
import { err, ok, type Result } from "@keel-kit/result";
export interface AnthropicOptions {
  fetch: FetchLike;
  apiKey: string;
  baseUrl?: string;
  retry: BackoffPolicy;
  clock: Clock;
  random: Random;
  limiter?: Limiter;
  logger?: Logger;
}
export const RETRYABLE: Readonly<Record<MessagesFailure["kind"], boolean>> = {
  rate_limited: true,
  overloaded: true,
  auth: false,
  invalid: false,
  network: true,
  aborted: false,
};
export function parseRetryAfter(value: string | null, nowMs: number): number | undefined {
  const s = value?.trim();
  if (!s) return undefined;
  const ms = /^\d+(\.\d+)?$/.test(s)
    ? Number(s) * 1000
    : /[a-z]/i.test(s)
      ? Date.parse(s) - nowMs
      : NaN;
  return Number.isSafeInteger(Math.ceil(ms)) ? Math.max(0, Math.ceil(ms)) : undefined;
}
function field(v: unknown, key: string): unknown {
  return v && typeof v === "object" ? Reflect.get(v, key) : undefined;
}
export function classifyResponse(
  status: number,
  headers: Headers,
  body: unknown,
  nowMs = 0,
): MessagesFailure | undefined {
  const type = field(field(body, "error"), "type"),
    delay = parseRetryAfter(headers.get("retry-after"), nowMs),
    hint = delay === undefined ? {} : { retryAfterMs: delay };
  if (
    status === 401 ||
    status === 403 ||
    type === "authentication_error" ||
    type === "permission_error"
  )
    return F.make("auth", "Authentication failed");
  if (status === 429 || type === "rate_limit_error")
    return F.make("rate_limited", "Rate limited", hint);
  if (status >= 500 || type === "overloaded_error" || type === "api_error")
    return F.make("overloaded", "Service unavailable", hint);
  if (status === 408 || status === 0) return F.make("network", "Network failure");
  if (status < 200 || status >= 300 || type !== undefined)
    return F.make("invalid", "Request refused", { status });
  return undefined;
}
const failure = (e: MessagesFailure): MessagesChunk => ({ type: "error", error: F.toWire(e) });
type Obj = Record<string, Json>;
function text(v: unknown) {
  if (typeof v !== "string") throw F.make("network", "Invalid text");
  return v;
}
function object(value: Json | undefined): Obj {
  if (!value || typeof value !== "object" || Array.isArray(value))
    throw F.make("network", "Invalid stream object");
  return value;
}
async function* events(response: Response, signal: AbortSignal) {
  const reader = response.body?.getReader();
  if (!reader) throw F.make("network", "Missing response");
  const cancel = () => {
    void reader.cancel().catch(() => {});
  };
  signal.addEventListener("abort", cancel, { once: true });
  const decoder = new TextDecoder();
  let pending = "";
  try {
    while (!signal.aborted) {
      const r = await reader.read();
      if (r.done) return;
      pending += decoder.decode(r.value, { stream: true });
      for (;;) {
        const match = /\r?\n\r?\n/.exec(pending);
        if (!match) break;
        const lines = pending.slice(0, match.index).split(/\r?\n/);
        pending = pending.slice(match.index + match[0].length);
        const data = lines
          .filter((l) => l.startsWith("data:"))
          .map((l) => l.slice(5))
          .join("\n");
        if (data) yield object(JSON.parse(data));
      }
    }
  } finally {
    signal.removeEventListener("abort", cancel);
    cancel();
  }
}
async function* decode(response: Response, signal: AbortSignal): AsyncGenerator<MessagesChunk> {
  const content: Obj[] = [],
    usage: Obj = {};
  let stopReason = "",
    partial = "",
    started = false,
    open = false;
  for await (const event of events(response, signal)) {
    if (signal.aborted) break;
    const index = Number(event["index"]);
    switch (event["type"]) {
      case "ping":
        break;
      case "error":
        throw classifyResponse(200, response.headers, event) ?? F.make("network", "Stream error");
      case "message_start": {
        if (started) throw F.make("network", "Repeated start");
        started = true;
        const m = object(event["message"]);
        Object.assign(usage, object(m["usage"]));
        yield MessagesChunkSchema.parse({
          type: "message_start",
          ...(m["id"] === undefined ? {} : { id: m["id"] }),
          model: m["model"],
        });
        break;
      }
      case "content_block_start": {
        if (!started || open || index !== content.length)
          throw F.make("network", "Unexpected block");
        open = true;
        partial = "";
        const block = object(event["content_block"]);
        content.push(block);
        if (block["type"] === "text" && typeof block["text"] === "string" && block["text"])
          yield { type: "text_delta", index, text: block["text"] };
        break;
      }
      case "content_block_delta": {
        const delta = object(event["delta"]),
          block = object(content[index]);
        if (!open || index !== content.length - 1) throw F.make("network", "Unexpected delta");
        if (delta["type"] === "input_json_delta") partial += text(delta["partial_json"]);
        else if (delta["type"] === "text_delta" && typeof delta["text"] === "string") {
          block["text"] = text(block["text"] ?? "") + delta["text"];
          yield { type: "text_delta", index, text: delta["text"] };
        } else if (delta["type"] === "thinking_delta")
          block["thinking"] = text(block["thinking"] ?? "") + text(delta["thinking"]);
        else if (delta["type"] === "signature_delta") block["signature"] = delta["signature"] ?? "";
        break;
      }
      case "content_block_stop": {
        if (!open || index !== content.length - 1) throw F.make("network", "Unexpected block end");
        open = false;
        const block = object(content[index]);
        if (partial) block["input"] = object(JSON.parse(partial));
        if (block["type"] === "tool_use") yield MessagesChunkSchema.parse({ ...block, index });
        break;
      }
      case "message_delta":
        Object.assign(usage, object(event["usage"]));
        stopReason = text(object(event["delta"])["stop_reason"] ?? "");
        break;
      case "message_stop": {
        if (!started || open || !stopReason || usage["output_tokens"] === undefined)
          throw F.make("network", "Incomplete message");
        const counts: Obj = {};
        for (const [raw, key] of Object.entries({
          input_tokens: "inputTokens",
          output_tokens: "outputTokens",
          cache_read_input_tokens: "cacheReadTokens",
          cache_creation_input_tokens: "cacheWriteTokens",
        }))
          if (usage[raw] !== undefined) counts[key] = usage[raw];
        yield {
          type: "done",
          message: { role: "assistant", content },
          usage: UsageSchema.parse(counts),
          stopReason,
        };
        return;
      }
    }
  }
  throw F.make("network", "Truncated stream");
}
export interface AnthropicClient extends MessagesClient {
  send(
    req: MessagesRequest,
    signal: AbortSignal,
  ): Promise<Result<{ message: Json; usage: Usage; stopReason: string }, MessagesFailure>>;
}
const aborted = () => F.make("aborted", "Request aborted");
export function createAnthropicClient(o: AnthropicOptions): AnthropicClient {
  const fetchRequest = o.fetch;
  async function* stream(req: MessagesRequest, signal: AbortSignal): AsyncGenerator<MessagesChunk> {
    const problem = (error: unknown) =>
      signal.aborted ? aborted() : F.is(error) ? error : F.make("network", "Request failed");
    const release = Promise.withResolvers<void>();
    try {
      if (signal.aborted) {
        yield failure(aborted());
        return;
      }
      if (o.limiter) {
        const start = Promise.withResolvers<void>();
        const admission = o.limiter.run(() => {
          start.resolve();
          return release.promise;
        }, signal);
        const result = await Promise.race([start.promise, admission]);
        if (result && !result.ok) {
          yield failure(signal.aborted ? aborted() : F.make("overloaded", "Queue full"));
          return;
        }
      }
      const opened = await retry(
        async () => {
          try {
            const response = await fetchRequest(
              (o.baseUrl ?? "https://api.anthropic.com").replace(/\/$/, "") + "/v1/messages",
              {
                method: "POST",
                signal,
                headers: {
                  "content-type": "application/json",
                  "anthropic-version": "2023-06-01",
                  "x-api-key": o.apiKey,
                },
                body: JSON.stringify({
                  model: req.model,
                  system: req.system,
                  messages: req.messages,
                  max_tokens: req.maxTokens,
                  stream: true,
                  tool_choice: req.toolChoice,
                  tools: req.tools?.map(({ name, description, inputSchema }) => ({
                    name,
                    description,
                    input_schema: inputSchema,
                  })),
                }),
              },
            );
            const error = classifyResponse(
              response.status,
              response.headers,
              response.ok ? undefined : await response.json().catch(() => undefined),
              o.clock.now(),
            );
            if (error) return err(error);
            const iterator = decode(response, signal),
              first = await iterator.next();
            if (first.done) return err(F.make("network", "Empty response"));
            return ok({ iterator, first: first.value });
          } catch (e) {
            return err(problem(e));
          }
        },
        {
          policy: o.retry,
          clock: o.clock,
          random: o.random,
          signal,
          shouldRetry: (e) =>
            "retryAfterMs" in e && e.retryAfterMs !== undefined
              ? { delayMs: e.retryAfterMs }
              : RETRYABLE[e.kind],
        },
      );
      if (!opened.ok) {
        yield failure(opened.error);
        return;
      }
      const { first, iterator } = opened.value;
      try {
        yield first;
        for await (const chunk of iterator) {
          if (signal.aborted) {
            yield failure(aborted());
            return;
          }
          yield chunk;
        }
      } finally {
        await iterator.return(undefined);
      }
    } catch (e) {
      yield failure(problem(e));
    } finally {
      release.resolve();
    }
  }
  return {
    stream,
    async send(req, signal) {
      for await (const c of stream(req, signal)) {
        if (c.type === "error") return err(c.error);
        if (c.type === "done")
          return ok({ message: c.message, stopReason: c.stopReason, usage: c.usage });
      }
      return err(F.make("network", "No message"));
    },
  };
}
