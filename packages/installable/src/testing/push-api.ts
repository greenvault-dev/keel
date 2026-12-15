import { err, ok } from "@keel-kit/result";
import { type PushApi, PushApiFailures } from "../index.ts";
export function memoryPushApi(key?: string): PushApi & { subscriptions: Map<string, string> } {
  const subscriptions = new Map<string, string>();
  return {
    subscriptions,
    async vapidKey() {
      return key;
    },
    async register(sub, id) {
      if (!sub.endpoint)
        return err(PushApiFailures.make("refused", "Missing endpoint", { status: 400 }));
      subscriptions.set(sub.endpoint, id);
      return ok();
    },
    async unregister(endpoint) {
      subscriptions.delete(endpoint);
    },
  };
}
