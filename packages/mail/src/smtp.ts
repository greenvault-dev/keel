import type { RuntimeMode, Secret } from "@keel-kit/env";
import { invariant, ok } from "@keel-kit/result";
import { createTransport } from "nodemailer";
import { z } from "zod";
import { checkEndpoint, type Endpoint, type MailSender } from "./index.ts";
import { checked, failed, uncertain } from "./send.ts";
export type SmtpOptions = Endpoint & { port: number; from: string; mode: RuntimeMode } & (
    | { user: string; password: Secret }
    | { user?: never; password?: never }
  );
export function smtpSender(o: SmtpOptions): MailSender {
  invariant(
    checkEndpoint(o.mode, o).ok && Number.isInteger(o.port) && o.port > 0 && o.port <= 65535,
    "unsafe SMTP endpoint",
  );
  const transport = createTransport({
    host: o.host,
    port: o.port,
    secure: o.tls === "implicit",
    ignoreTLS: o.tls === "plain",
    requireTLS: o.tls === "starttls",
    tls: { rejectUnauthorized: !o.allowSelfSigned },
    disableFileAccess: true,
    disableUrlAccess: true,
    ...(o.password ? { auth: { user: o.user, pass: o.password.reveal() } } : {}),
  });
  const from = o.from;
  return checked({
    kind: "smtp",
    from,
    async send(m) {
      try {
        const info = await transport.sendMail({
          from,
          to: m.to,
          subject: m.subject,
          messageId: m.messageId,
          text: m.text,
          ...(m.html ? { html: m.html } : {}),
          ...(m.replyTo ? { replyTo: m.replyTo } : {}),
          ...(m.inReplyTo ? { inReplyTo: m.inReplyTo } : {}),
          attachments: (m.attachments ?? []).map((a) => ({
            filename: a.filename,
            contentType: a.contentType,
            content: Buffer.from(a.content),
          })),
        });
        return ok({ detail: "accepted", providerId: info.messageId });
      } catch (error) {
        const parsed = z
          .object({
            originalCode: z.string().optional(),
            responseCode: z.number().optional(),
            code: z.string().optional(),
            command: z.string().optional(),
          })
          .safeParse(error);
        const { responseCode, code, command, originalCode } = parsed.data ?? {};
        if (responseCode && responseCode >= 400 && responseCode < 600)
          return failed(responseCode < 500);
        if (code === "EAUTH" || code === "ETLS") return failed(false);
        if (
          command === "CONN" &&
          ["ECONNREFUSED", "ENOTFOUND", "EAI_AGAIN", "ENETUNREACH", "EDNS"].includes(
            originalCode ?? code ?? "",
          )
        )
          return failed(true);
        return uncertain();
      }
    },
  });
}
