// push/testing/subscription-store (neutral): an in-memory SubscriptionStore that records every noted result.

import type { SendResult, SubscriptionStore } from "../send.ts";
import type { PushSubscriptionInput } from "../subscription.ts";

export interface NotedResult {
  owner: string;
  deviceId: string;
  result: SendResult;
  at: number;
}

export interface MemorySubscriptionStore extends SubscriptionStore {
  /** Every noteResult call for a known device, in order. */
  readonly noted: readonly NotedResult[];
}

export function memorySubscriptionStore(): MemorySubscriptionStore {
  const owners = new Map<string, Map<string, PushSubscriptionInput>>();
  const noted: NotedResult[] = [];
  return {
    noted,
    upsert(owner, deviceId, s) {
      const devices = owners.get(owner) ?? new Map<string, PushSubscriptionInput>();
      devices.set(deviceId, { endpoint: s.endpoint, p256dh: s.p256dh, auth: s.auth });
      owners.set(owner, devices);
      return Promise.resolve();
    },
    remove(owner, deviceId) {
      const devices = owners.get(owner);
      devices?.delete(deviceId);
      if (devices?.size === 0) owners.delete(owner);
      return Promise.resolve();
    },
    list(owner) {
      const devices = owners.get(owner) ?? new Map<string, PushSubscriptionInput>();
      return Promise.resolve(
        [...devices].map(([deviceId, s]) => ({ deviceId, subscription: { ...s } })),
      );
    },
    noteResult(owner, deviceId, result, at) {
      if (owners.get(owner)?.has(deviceId) === true) noted.push({ owner, deviceId, result, at });
      return Promise.resolve();
    },
  };
}
