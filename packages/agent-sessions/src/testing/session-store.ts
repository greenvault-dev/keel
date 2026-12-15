import type { SessionRecord, SessionStore } from "../types.ts";
export function memorySessionStore(): SessionStore {
  const records = new Map<string, SessionRecord>();
  return {
    async load(key) {
      const record = records.get(key);
      return record && { ...record };
    },
    async save(key, patch) {
      records.set(key, { ...records.get(key), ...patch });
    },
  };
}
