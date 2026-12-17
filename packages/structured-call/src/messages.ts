import {
  type MessagesClient,
  type MessagesWireFailure,
  messageContent,
} from "@keel-kit/agent-contract/messages";
import type { Json } from "@keel-kit/base";
import { assertNever, err, ok } from "@keel-kit/result";
import { type CallFailure, CallFailures, type Completer } from "./types.ts";

function classify(failure: MessagesWireFailure): CallFailure {
  switch (failure.kind) {
    case "rate_limited":
    case "auth":
    case "aborted":
      return failure;
    case "overloaded":
      return CallFailures.make("overloaded", failure.message);
    case "invalid":
      return CallFailures.make("refused", failure.message);
    case "network":
      return CallFailures.make("error", failure.message);
    default:
      return assertNever(failure);
  }
}

/** Force a single tool. A tool input must be an object, even for an array or scalar schema. */
export function messagesCompleter({
  client,
  toolName,
}: {
  client: MessagesClient;
  toolName: string;
}): Completer {
  return {
    id: "messages",
    structured: "native",
    async complete(r, signal) {
      const schema = r.jsonSchema;
      const wrapped = !(
        schema !== null &&
        typeof schema === "object" &&
        !Array.isArray(schema) &&
        schema["type"] === "object"
      );
      const inputSchema: Json = wrapped
        ? {
            type: "object",
            properties: { value: schema },
            required: ["value"],
            additionalProperties: false,
          }
        : schema;
      const chunks = client.stream(
        {
          model: r.model,
          system: r.system,
          maxTokens: r.maxOutputTokens,
          messages: [{ role: "user", content: messageContent(r.input) }],
          tools: [{ name: toolName, description: "Return the structured answer.", inputSchema }],
          toolChoice: { type: "tool", name: toolName },
        },
        signal,
      );
      let model: string | undefined,
        output: Json | undefined,
        uses = 0;
      for await (const chunk of chunks) {
        switch (chunk.type) {
          case "message_start":
            model = chunk.model;
            break;
          case "text_delta":
            break;
          case "error":
            return err(classify(chunk.error));
          case "tool_use": {
            uses++;
            if (chunk.name === toolName) {
              const data = chunk.input;
              if (!wrapped) output = data;
              else if (
                data !== null &&
                typeof data === "object" &&
                !Array.isArray(data) &&
                Object.hasOwn(data, "value")
              )
                output = data["value"];
            }
            break;
          }
          case "done": {
            const usage = chunk.usage;
            if (chunk.stopReason === "max_tokens")
              return err({ ...CallFailures.make("truncated", "Token limit reached"), usage });
            if (chunk.stopReason === "refusal")
              return err({ ...CallFailures.make("refused", "Request refused"), usage });
            if (!model || uses !== 1 || output === undefined || chunk.stopReason !== "tool_use") {
              return err({
                ...CallFailures.make("invalid_output", "Expected exactly one forced tool result"),
                ...(model ? { model } : {}),
                usage,
              });
            }
            return ok({ output, model, usage });
          }
          default:
            return assertNever(chunk);
        }
      }
      return err(CallFailures.make("error", "Incomplete stream"));
    },
  };
}
