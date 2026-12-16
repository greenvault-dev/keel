import { type Err, err, invariant } from "@keel-kit/result";
import {
  checkMessage,
  isMailAddress,
  type MailFailure,
  MailFailures,
  type MailSender,
} from "./index.ts";
export function failed(retryable: boolean): Err<MailFailure> {
  return err(MailFailures.make("failed", "mail rejected", { retryable }));
}
export function uncertain(): Err<MailFailure> {
  return err(MailFailures.make("uncertain", "delivery unknown"));
}
export function checked(sender: MailSender): MailSender {
  invariant(isMailAddress(sender.from), "invalid sender");
  return {
    ...sender,
    async send(m) {
      return checkMessage(m).ok ? sender.send(m) : failed(false);
    },
  };
}
