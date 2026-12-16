# @keel-kit/mail

## Purpose

Send one addressed message through a local file or SMTP. A missing acknowledgement may mean that delivery already happened.

## Install

Install `@keel-kit/mail` and its peers. The Node transports come from `./outbox` and `./smtp`. The SMTP adapter uses the bundled dependency nodemailer.

## API

Run this ES module to append one local message. The outbox contains plaintext and base64 attachment bytes. Use a private directory.

```js
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { systemClock, systemRandom } from "@keel-kit/base";
import { newMessageId } from "@keel-kit/mail";
import { outboxSender } from "@keel-kit/mail/outbox";

const file = join(mkdtempSync(join(tmpdir(), "mail-")), "outbox.ndjson");
const sender = outboxSender({ file, from: "from@example.com", clock: systemClock() });
const messageId = newMessageId("example.com", systemRandom);
const result = await sender.send({ messageId, to: "to@example.com", subject: "Paired", text: "Device connected." });
if (!result.ok) throw new Error(result.error.kind);
console.log(JSON.parse(readFileSync(file, "utf8")).messageId === messageId);
```

## Seams

For `mailEnv("APP_", { required: true })`, set APP_OUTBOX and APP_OUTBOX_FROM or set APP_SMTP_HOST, APP_SMTP_PORT, APP_SMTP_TLS, APP_SMTP_FROM, APP_SMTP_USER and APP_SMTP_PASSWORD_FILE. Pass the loaded values and mode to `senderFromEnv` from `./node` with a clock and random source. Development and test accept only loopback. Remote SMTP needs implicit TLS or mandatory STARTTLS and a verified certificate. Direct `smtpSender` construction permits a local sink without credentials. Use `checkMessage` with a total attachment byte limit before queueing.

## Testing

Use `memorySender` from `./testing/sender` with scripted Results. Run `describeSenderConformance` from `./testing` with a disposable sender. The contract sends a message.

## Lessons

Persist the message ID before the first send. Only retry a `failed` result with `retryable: true`. Stop on `uncertain` and reconcile by ID. Sender acceptance alone cannot prove inbox delivery.
