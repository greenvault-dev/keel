import type { KeyValueStorage } from "../index.ts";
export function memoryStorage(init: Readonly<Record<string, string>> = {}): KeyValueStorage {
  const entries = new Map(Object.entries(init));
  return {
    get: (key) => entries.get(key) ?? null,
    set: (key, value) => {
      entries.set(key, value);
    },
    remove: (key) => {
      entries.delete(key);
    },
    keys: () => [...entries.keys()],
  };
}
