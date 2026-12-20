import { type Json, systemClock, systemIds, systemRandom } from "@keel-kit/base";
import {
  askProductFold,
  type ChatStore,
  createChatStore,
  createDraftStore,
  DraftSchema,
  httpTransport,
  type ProductFold,
} from "@keel-kit/chat-state";
import { storedItem } from "@keel-kit/device";
import { browserStorage } from "@keel-kit/device/web";
import { DocumentOutputSchema } from "@keel-kit/documents/tasks";
import { createLogFeed, sseTransport } from "@keel-kit/log-stream/client";
import { endpoint } from "./protocol.ts";
import { createReportClient, localFetch } from "./report-client.ts";

const product: ProductFold = {
  prefix: "document.",
  key: (row) => row.key ?? String(row.seq),
  fold(previous, row) {
    const result = DocumentOutputSchema.safeParse(row.body);
    return result.success ? result.data : previous;
  },
};

export function createExampleClient() {
  const client = createReportClient();
  const storage = browserStorage("local");
  const item = (key: string) =>
    storage && storedItem(storage, "workspace:" + client.scope() + ":draft:" + key, DraftSchema);
  const drafts = createDraftStore({
    load: (key) => item(key)?.load(),
    save: (key, draft) => item(key)?.save(draft),
  });
  const chats = new Map<string, ChatStore>();
  function closeChats() {
    for (const store of chats.values()) store.dispose();
    chats.clear();
  }
  client.controls.subscribe(closeChats);
  const targets = new Map<string, string>();
  function chat(key: string, documentId?: string): ChatStore {
    const settings = client.controls.get();
    if (documentId) targets.set(key, documentId);
    const held = chats.get(key);
    if (held) {
      chats.delete(key);
      chats.set(key, held);
      return held;
    }
    // Bound simultaneously open HTTP streams. An evicted store replays the
    // session log and restores its composer on next use.
    if (chats.size >= 3) {
      const oldest = chats.keys().next().value;
      if (oldest) {
        chats.get(oldest)?.dispose();
        chats.delete(oldest);
      }
    }
    const query = "?key=" + encodeURIComponent(key);
    const feed = createLogFeed<{ type: string; [key: string]: Json }>({
      scope: key,
      from: null,
      clock: systemClock,
      random: systemRandom,
      backoff: { baseMs: 500, maxMs: 5000, jitter: "none", maxAttempts: 10 },
      transport: sseTransport({ fetch: localFetch, url: () => endpoint + "stream" + query }),
    });
    const store = createChatStore({
      key,
      feed,
      drafts,
      clock: systemClock,
      ids: systemIds,
      meta: () => ({}),
      rows: { products: [askProductFold, product] },
      ...(settings.readonly || settings.hideSource
        ? {}
        : {
            transport: httpTransport({
              fetch: (url, init) => {
                const target = targets.get(key);
                return localFetch(
                  typeof url === "string" && target
                    ? url + "&document=" + encodeURIComponent(target)
                    : url,
                  init,
                );
              },
              url: endpoint + "dispatch" + query,
            }),
          }),
    });
    chats.set(key, store);
    return store;
  }
  return {
    ...client,
    chat,
    async propose(documentId: string) {
      const key = client.sessionFor(documentId);
      if (!key) throw new Error("Open a task first.");
      const sent = await chat(key, documentId).send([
        { type: "text", text: "Check the draft against the latest tally and suggest changes." },
      ]);
      if (!sent.ok || sent.value.status !== "ok") throw new Error("Unable to request changes.");
    },
    dispose() {
      closeChats();
      client.dispose();
    },
  };
}
export type ExampleClient = ReturnType<typeof createExampleClient>;
