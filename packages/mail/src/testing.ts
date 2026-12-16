import {
  type Contract,
  defineContract,
  type RunOptions,
  runContract,
  type TestApi,
} from "@keel-kit/contract-kit";
import type { MailSender } from "./index.ts";
export const senderContract: Contract<MailSender> = defineContract<MailSender>("sender", [
  {
    name: "accepts a caller's message id and rejects a second recipient",
    async run(sender, ctx) {
      const m = {
        messageId: "<one@example.com>",
        to: "to@example.com",
        text: "body",
        subject: "test",
      };
      ctx.equal((await sender.send(m)).ok, true);
      ctx.equal((await sender.send({ ...m, to: "to@example.com,more@example.com" })).ok, false);
    },
  },
]);
export function describeSenderConformance(
  make: () => MailSender | Promise<MailSender>,
  api: TestApi,
  o?: RunOptions,
): void {
  runContract(senderContract, make, api, o);
}
