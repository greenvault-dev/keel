import { ok } from "@keel-kit/result";
import type { MailMessage, MailSender } from "../index.ts";
import { checked } from "../send.ts";
export function memorySender(
  script: readonly Awaited<ReturnType<MailSender["send"]>>[] = [],
): MailSender & { messages: MailMessage[] } {
  const messages: MailMessage[] = [];
  return {
    ...checked({
      from: "from@example.com",
      kind: "outbox",
      async send(m) {
        messages.push(structuredClone(m));
        return script[messages.length - 1] ?? ok({ detail: "recorded" });
      },
    }),
    messages,
  };
}
