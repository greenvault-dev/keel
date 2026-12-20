import { createDraftStore, type DraftStore } from "../index.ts";
export function memoryDraftStore(): DraftStore {
  return createDraftStore();
}
