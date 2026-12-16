import { mkdtempSync, readFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { systemClock, systemRandom } from "@keel-kit/base";
import { vitestApi } from "@keel-kit/contract-kit/vitest";
import { invariant, ok } from "@keel-kit/result";
import { afterEach, expect, it } from "vitest";
import { checkEndpoint, mailEnv, newMessageId } from "../src/index.ts";
import { senderFromEnv } from "../src/node.ts";
import { outboxSender } from "../src/outbox.ts";
import { smtpSender } from "../src/smtp.ts";
import { memorySender } from "../src/testing/sender.ts";
import { describeSenderConformance } from "../src/testing.ts";

const from = "from@example.com",
  clock = systemClock(),
  file = join(mkdtempSync(join(tmpdir(), "outbox-")), "mail.ndjson");
const host = "127.0.0.1";
const message = {
  to: "to@example.com",
  subject: "test",
  text: "body",
  messageId: newMessageId("example.com", systemRandom),
};
const servers = new Set<ReturnType<typeof createServer>>();
afterEach(() => {
  for (const server of servers) server.close();
  servers.clear();
});
async function sink(answer = "250 accepted") {
  const received: string[] = [];
  const server = createServer((socket) => {
    socket.setEncoding("utf8");
    socket.write("220 ready\r\n");
    let buffer = "",
      data = false;
    socket.on("data", (chunk) => {
      buffer += String(chunk);
      while (buffer.includes("\r\n")) {
        const i = buffer.indexOf("\r\n"),
          line = buffer.slice(0, i);
        buffer = buffer.slice(i + 2);
        if (data) {
          if (line !== ".") {
            received.push(line);
            continue;
          }
          data = false;
          if (!answer) {
            socket.end();
            return;
          }
          socket.write(answer + "\r\n");
        } else if (line === "DATA") {
          data = true;
          socket.write("354 go\r\n");
        } else if (line === "QUIT") socket.end("221 bye\r\n");
        else socket.write("250 OK\r\n");
      }
    });
  });
  servers.add(server);
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, host, resolve);
  });
  const address = server.address();
  invariant(address && typeof address === "object", "sink");
  return {
    sender: smtpSender({ host, port: address.port, tls: "plain", mode: "test", from }),
    received,
    server,
  };
}
describeSenderConformance(memorySender, vitestApi, { label: "memory" });
describeSenderConformance(() => outboxSender({ file, clock, from }), vitestApi, { label: "file" });
describeSenderConformance(async () => (await sink()).sender, vitestApi, { label: "SMTP" });
it("keeps explicit refusals separate from a lost DATA acknowledgement", async () => {
  for (const [reply, expected] of [
    ["451 later", { kind: "failed", retryable: true }],
    ["550 refused", { kind: "failed", retryable: false }],
    ["", { kind: "uncertain" }],
  ] as const) {
    const { sender, received } = await sink(reply);
    expect(await sender.send(message)).toEqual({
      ok: false,
      error: { ...expected, message: expect.any(String) },
    });
    expect(received).toContain("Message-ID: " + message.messageId);
  }
  const { server, sender } = await sink();
  await new Promise<void>((resolve) => server.close(() => resolve()));
  servers.delete(server);
  expect(await sender.send(message)).toMatchObject({ error: { kind: "failed", retryable: true } });
});
it("selects only one transport and records the chosen id and bytes", async () => {
  const contract = mailEnv("APP_", { required: true });
  const source = { env: { APP_OUTBOX: file, APP_OUTBOX_FROM: from }, readFile: () => ok("test") };
  expect(contract.load({ ...source, env: { ...source.env, APP_SMTP_HOST: host } }).ok).toBe(false);
  const result = contract.load(source);
  invariant(result.ok, "load");
  const sender = senderFromEnv(result.value.values, { mode: "test", clock, random: systemRandom });
  expect(
    (
      await sender?.send({
        ...message,
        attachments: [
          {
            filename: "data",
            contentType: "application/octet-stream",
            content: new Uint8Array([1, 2]),
          },
        ],
      })
    )?.ok,
  ).toBe(true);
  expect(readFileSync(file, "utf8")).toContain(message.messageId);
  expect(readFileSync(file, "utf8")).toContain("AQI=");
  const remote = { host: "example.com", tls: "starttls" } as const;
  expect(checkEndpoint("test", remote).ok).toBe(false);
  expect(checkEndpoint("production", remote).ok).toBe(true);
  expect(checkEndpoint("production", { ...remote, tls: "plain" }).ok).toBe(false);
  expect(checkEndpoint("production", { ...remote, allowSelfSigned: true }).ok).toBe(false);
});
