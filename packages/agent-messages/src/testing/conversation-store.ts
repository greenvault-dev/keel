import type { Json } from "@keel-kit/base";
import type { ConversationStore } from "../index.ts";
export function memoryConversationStore(): ConversationStore {
  const rows = new Map<string, readonly Json[]>();
  return {
    async load(handle) {
      return structuredClone(rows.get(handle));
    },
    async append(handle, messages) {
      rows.set(handle, [...(rows.get(handle) ?? []), ...structuredClone(messages)]);
    },
    async *list() {
      for (const handle of rows.keys()) yield { handle };
    },
  };
}
