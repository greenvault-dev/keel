import { appendFile } from "node:fs/promises";
import { type Clock, createKeyedLane } from "@keel-kit/base";
import { ok } from "@keel-kit/result";
import type { MailSender } from "./index.ts";
import { checked, uncertain } from "./send.ts";

const lane = createKeyedLane();
export function outboxSender({
  file,
  from,
  clock,
}: {
  file: string;
  from: string;
  clock: Pick<Clock, "now">;
}): MailSender {
  return checked({
    kind: "outbox",
    from,
    async send(m) {
      const line =
        JSON.stringify({
          ...m,
          from,
          at: clock.now(),
          attachments: m.attachments?.map((a) => ({
            ...a,
            content: Buffer.from(a.content).toString("base64"),
          })),
        }) + "\n";
      try {
        await lane.run(file, () => appendFile(file, line, { mode: 0o600, flush: true }));
        return ok({ detail: "recorded", providerId: m.messageId });
      } catch {
        return uncertain();
      }
    },
  });
}
