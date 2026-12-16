import type { Clock, Random } from "@keel-kit/base";
import type { InferEnv, RuntimeMode } from "@keel-kit/env";
import type { Logger } from "@keel-kit/log";
import type { MailEnvShape, MailSender } from "./index.ts";
import { outboxSender } from "./outbox.ts";
import { smtpSender } from "./smtp.ts";
export function senderFromEnv(
  { mail }: InferEnv<MailEnvShape>,
  o: { mode: RuntimeMode; clock: Clock; random: Random; logger?: Logger },
): MailSender | undefined {
  if (!mail) return undefined;
  o.logger?.debug("mail.selected", { kind: mail.which });
  if (mail.which === "outbox")
    return outboxSender({
      file: mail.values.OUTBOX,
      from: mail.values.OUTBOX_FROM,
      clock: o.clock,
    });
  const v = mail.values;
  return smtpSender({
    host: v.SMTP_HOST,
    port: v.SMTP_PORT,
    tls: v.SMTP_TLS,
    user: v.SMTP_USER,
    password: v.SMTP_PASSWORD,
    from: v.SMTP_FROM,
    mode: o.mode,
  });
}
