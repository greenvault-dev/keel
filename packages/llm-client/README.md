# @keel-kit/llm-client

## Purpose

Stream Anthropic Messages through the shared MessagesClient, including tool arguments, usage and typed failures. Collect a complete assistant message with send.

## Install

Install `@keel-kit/llm-client` and its peers. Inject fetch, clock, random and a bounded retry policy.

## API

This example uses a local fixture.

```js
import { createAnthropicClient } from "@keel-kit/llm-client";
import { systemClock as clock, systemRandom as random } from "@keel-kit/base";
const client = createAnthropicClient({ clock, random, apiKey: "fixture", fetch: async () => new Response(null, { status: 401 }), retry: { baseMs: 20, maxMs: 200, maxAttempts: 2, jitter: "full" } });
const result = await client.send({ model: "fixture", messages: [{ role: "user", content: "Hello" }], maxTokens: 32 }, new AbortController().signal);
if (!result.ok) console.log(result.error.kind);
```

## Seams

Supply the service origin as baseUrl. The adapter posts to `/v1/messages`. Use a trusted endpoint because the request includes the API key. A limiter slot covers the whole stream. Consume or close it. Request bodies and response contents stay out of logs.

## Testing

The shared MessagesClient suite runs with fake fetch and streamed events, including a stalled response interrupted after its first chunk. Tests need no credentials.

## Lessons

The first request counts toward maxAttempts. Retry-After overrides the backoff for retryable failures. A partially streamed response ends with a single error chunk. Treat max_tokens as a stop reason. Use the complete message in the done chunk for continuation.
