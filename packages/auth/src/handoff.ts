import { invariant } from "@keel-kit/result";
import type { Handoff, HandoffStore } from "./model.ts";
export function memoryHandoffStore(capacity = 512): HandoffStore {
  invariant(Number.isSafeInteger(capacity) && capacity > 0, "invalid handoff capacity");
  const pending = new Map<string, { expiresAt: number; approval?: Handoff }>();
  function prune(now: number) {
    for (const [key, row] of pending) if (row.expiresAt <= now) pending.delete(key);
  }
  return {
    async reserve(hash, expiresAt, now) {
      prune(now);
      if (expiresAt <= now || pending.size >= capacity || pending.has(hash)) return false;
      pending.set(hash, { expiresAt });
      return true;
    },
    async approve(hash, approval, now) {
      const slot = pending.get(hash);
      if (slot && slot.expiresAt > now && !slot.approval) slot.approval = { ...approval };
    },
    async take(hash, now) {
      const slot = pending.get(hash);
      if (!slot?.approval || slot.expiresAt <= now) return null;
      pending.delete(hash);
      return slot.approval;
    },
    async prune(now) {
      prune(now);
    },
  };
}
