import { invariant } from "@keel-kit/result";
import type { PairingChannel, PairingCloseReason } from "../index.ts";
export function fakeChannel(): PairingChannel & { token?: string; reason?: PairingCloseReason } {
  return {
    isOpen() {
      return !this.token && !this.reason;
    },
    send(token) {
      invariant(this.isOpen(), "channel closed");
      this.token = token;
    },
    close(reason) {
      this.reason = reason;
    },
  };
}
