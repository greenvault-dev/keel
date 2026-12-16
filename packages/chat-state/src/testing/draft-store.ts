import type { Draft, DraftStore } from "../index.ts";
export function memoryDraftStore(): DraftStore {
  const drafts = new Map<string, Draft>();
  return {
    load: (key) => structuredClone(drafts.get(key)),
    save(key, draft) {
      drafts.set(key, structuredClone(draft));
    },
  };
}
