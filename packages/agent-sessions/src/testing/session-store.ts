import type { SessionRecord, SessionStore } from "../types.ts";
export function memorySessionStore(): SessionStore {
  const records = new Map<string, SessionRecord>();
  return {
    async load(key) {
      const record = records.get(key);
      return record && structuredClone(record);
    },
    async save(key, record) {
      records.set(key, structuredClone(record));
    },
  };
}
