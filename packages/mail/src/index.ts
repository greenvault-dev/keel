import { type Random, randomToken } from "@keel-kit/base";
import {
  defineEnv,
  type EnvContract,
  envGroup,
  envOneOf,
  envVar,
  type OneOf,
  type RuntimeMode,
  type VarGroup,
  type VarSpec,
} from "@keel-kit/env";
import { isLoopbackHost } from "@keel-kit/http-guard";
import {
  defineFailures,
  err,
  type FailureOf,
  type Failures,
  invariant,
  ok,
  type Result,
} from "@keel-kit/result";
import { z } from "zod";

export interface MailAttachment {
  filename: string;
  contentType: string;
  content: Uint8Array;
}
export interface MailMessage {
  messageId: string;
  to: string;
  subject: string;
  text: string;
  html?: string;
  replyTo?: string;
  inReplyTo?: string;
  attachments?: readonly MailAttachment[];
}
export const MailFailures: Failures<{ failed: { retryable: boolean }; uncertain: {} }> =
  defineFailures({ failed: z.object({ retryable: z.boolean() }), uncertain: z.object({}) });
export type MailFailure = FailureOf<typeof MailFailures>;
export const TRANSPORT_KINDS = ["outbox", "smtp"] as const;
export type TransportKind = (typeof TRANSPORT_KINDS)[number];
export interface MailSender {
  readonly kind: TransportKind;
  readonly from: string;
  send(m: MailMessage): Promise<Result<{ detail: string; providerId?: string }, MailFailure>>;
}
const address = z.email().max(254);
export function isMailAddress(v: string): boolean {
  return address.safeParse(v).success;
}
export function newMessageId(domain: string, random: Random): string {
  invariant(isMailAddress("id@" + domain), "invalid message domain");
  return "<" + randomToken(random) + "@" + domain + ">";
}
export const MessageFailures: Failures<{
  bad_recipient: {};
  attachment_too_large: {};
  empty_body: {};
  bad_header: {};
}> = defineFailures({
  bad_recipient: z.object({}),
  attachment_too_large: z.object({}),
  empty_body: z.object({}),
  bad_header: z.object({}),
});
export type MessageFailure = FailureOf<typeof MessageFailures>;
export function checkMessage(
  m: MailMessage,
  o: { maxAttachmentBytes?: number } = {},
): Result<void, MessageFailure> {
  if (!isMailAddress(m.to) || (m.replyTo !== undefined && !isMailAddress(m.replyTo)))
    return err(MessageFailures.make("bad_recipient", "invalid recipient"));
  if (!m.text.trim() && !m.html?.trim())
    return err(MessageFailures.make("empty_body", "empty body"));
  const files = m.attachments ?? [];
  if (
    !m.messageId.trim() ||
    [
      m.subject,
      m.inReplyTo,
      m.messageId,
      ...files.flatMap((f) => [f.filename, f.contentType]),
    ].some((v) => v && /[\r\n]/.test(v))
  )
    return err(MessageFailures.make("bad_header", "invalid header"));
  if (files.reduce((sum, f) => sum + f.content.byteLength, 0) > (o.maxAttachmentBytes ?? Infinity))
    return err(MessageFailures.make("attachment_too_large", "attachment budget exceeded"));
  return ok();
}
const modes = ["implicit", "starttls", "plain"] as const;
export interface Endpoint {
  host: string;
  tls: (typeof modes)[number];
  allowSelfSigned?: boolean;
}
export const EndpointFailures: Failures<{ endpoint_refused: {} }> = defineFailures({
  endpoint_refused: z.object({}),
});
export type EndpointRefused = FailureOf<typeof EndpointFailures>;
export function checkEndpoint(mode: RuntimeMode, e: Endpoint): Result<void, EndpointRefused> {
  const local = isLoopbackHost(e.host, { subdomains: false });
  if (
    !e.host ||
    e.host !== e.host.trim() ||
    !modes.includes(e.tls) ||
    (!local && (mode !== "production" || e.tls === "plain" || e.allowSelfSigned))
  )
    return err(EndpointFailures.make("endpoint_refused", "unsafe mail endpoint"));
  return ok();
}
type Field<T = string> = VarSpec<T, false, false>;
export type MailEnvShape = {
  mail: OneOf<{
    outbox: VarGroup<{ OUTBOX: Field; OUTBOX_FROM: Field }>;
    smtp: VarGroup<{
      SMTP_HOST: Field;
      SMTP_PORT: Field<number>;
      SMTP_TLS: Field<Endpoint["tls"]>;
      SMTP_USER: Field;
      SMTP_PASSWORD: VarSpec<string, true, false>;
      SMTP_FROM: Field;
    }>;
  }>;
};
const field = (description: string) => envVar(z.string().min(1), { description });
export function mailEnv(prefix: string, o: { required?: boolean } = {}): EnvContract<MailEnvShape> {
  const from = envVar(address, { description: "Sender address." });

  return defineEnv({
    prefix,
    vars: {
      mail: envOneOf({
        name: "mail",
        required: o.required ?? false,
        groups: {
          outbox: envGroup({
            group: "outbox",
            vars: { OUTBOX: field("Outbox path."), OUTBOX_FROM: from },
          }),
          smtp: envGroup({
            group: "smtp",
            vars: {
              SMTP_HOST: field("SMTP host."),
              SMTP_PORT: envVar(z.coerce.number().int().min(1).max(65535), {
                description: "SMTP port.",
              }),
              SMTP_TLS: envVar(z.enum(modes), { description: "TLS mode." }),
              SMTP_USER: field("SMTP user."),
              SMTP_PASSWORD: envVar(z.string().min(1), {
                description: "SMTP credential.",
                secret: true,
              }),
              SMTP_FROM: from,
            },
          }),
        },
      }),
    },
  });
}
