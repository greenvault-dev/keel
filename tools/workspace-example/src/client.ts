import { type Json, systemClock, systemIds, systemRandom } from "@keel-kit/base";
import {
  askProductFold,
  type ChatStore,
  type ChatTransport,
  createChatStore,
  createDraftStore,
  DraftSchema,
  httpTransport,
  type ProductFold,
} from "@keel-kit/chat-state";
import type { ThreadSource, ThreadSummary } from "@keel-kit/chat-state/threads";
import { msg } from "@keel-kit/copy";
import { storedItem } from "@keel-kit/device";
import { browserStorage } from "@keel-kit/device/web";
import { DocumentOutputSchema, type Task, TaskStartedSchema } from "@keel-kit/documents/tasks";
import { createLogFeed, sseTransport } from "@keel-kit/log-stream/client";
import type { TaskAbout } from "@keel-kit/workspace";
import { exampleCopy } from "./copy.ts";
import { answersIn, endpoint, textOf } from "./protocol.ts";
import { createReportClient, localFetch } from "./report-client.ts";
import { DRAFT, SEND_TOOL, SendSchema } from "./tools.ts";

/** The rows that the host writes about documents and about tasks that a chat started. */
const products = [
  { prefix: "document.", schema: DocumentOutputSchema },
  { prefix: "task.", schema: TaskStartedSchema },
].map(
  ({ prefix, schema }): ProductFold => ({
    prefix,
    key: (row) => row.key ?? String(row.seq),
    fold(previous, row) {
      const result = schema.safeParse(row.body);
      return result.success ? result.data : previous;
    },
    turnId: (state) => schema.safeParse(state).data?.turnId,
  }),
);
const transport = httpTransport({ fetch: localFetch, url: endpoint + "dispatch" });

export interface ExampleClientOptions {
  selection?(this: void, documentId: string): string | undefined;
  /** Stores what the author typed into an open report. False means that it could not be stored. */
  stored(this: void, documentId: string): Promise<boolean>;
  /** Resolves once nothing of the report waits to be stored any more. */
  saved(this: void, documentId: string): Promise<void>;
}
export function createExampleClient({ stored, saved, selection }: ExampleClientOptions) {
  const tabId = systemIds.next();
  function context(documentId: string): Record<string, Json> {
    const cells = selection?.(documentId);
    return { documentId, tabId, ...(cells && { selection: cells }) };
  }
  const client = createReportClient({ tabId, stored });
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
  let access = client.controls.get();
  client.controls.subscribe(() => {
    const { readonly, hideSource } = client.controls.get();
    // What else is set does not touch the chats.
    if (readonly !== access.readonly || hideSource !== access.hideSource) closeChats();
    access = { ...access, readonly, hideSource };
  });
  const targets = new Map<string, string>();
  const talks = client.conversations;
  /** The conversation on screen, and how many answers of each this tab has shown. */
  let open: string | undefined;
  const seen = new Map<string, number>();
  let threads: readonly ThreadSummary[] = [];
  let told: ReturnType<typeof talks.get> | undefined;
  const conversations: ThreadSource = {
    subscribe: talks.subscribe,
    threads() {
      const now = talks.get();
      if (told === now) return threads;
      told = now;
      threads = now.map(
        ({ title, answers, documentId: _, asks: __, used: ___, sent: ____, ...thread }) => {
          // What was there when the tab opened is no news.
          if (thread.key === open || !seen.has(thread.key)) seen.set(thread.key, answers);
          const unseen = Math.max(0, answers - (seen.get(thread.key) ?? 0));
          return { ...thread, title: { data: title }, unseen };
        },
      );
      return threads;
    },
  };
  function look(key: string) {
    if (open === key) return;
    const left = open === undefined ? undefined : chats.get(open)?.getState().transcript;
    if (open !== undefined && left) seen.set(open, answersIn(left));
    open = key;
  }
  function chat(key: string, documentId?: string): ChatStore {
    look(key);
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
      // The assistant works on the report that is open when the message goes out.
      meta: () => context(targets.get(key) ?? ""),
      rows: { products: [askProductFold, ...products] },
      // The question names the draft as it reads now, so the text on the screen has to be there before it goes out.
      async beforeResponse({ tool }, { kind }) {
        const { data } = SendSchema.safeParse(tool?.input);
        if (kind !== "allow" || tool?.name !== SEND_TOOL || data?.version !== DRAFT)
          return undefined;
        const reportId = targets.get(key) ?? "";
        if (await stored(reportId)) return undefined;
        return { reason: msg(exampleCopy, "sendUnsaved"), until: saved(reportId) };
      },
      ...(settings.readonly || settings.hideSource ? {} : { transport }),
    });
    chats.set(key, store);
    return store;
  }
  /** Tells a conversation that may not be open to stop or to go on. It neither opens it nor counts it as seen. */
  const dispatch: ChatTransport["dispatch"] = ({ key, command, ...rest }) => {
    const { documentId } = talks.get().find((thread) => thread.key === key) ?? {};
    return transport.dispatch({
      ...rest,
      key,
      // The same as a message from the chat itself.
      command:
        command.op === "send" && documentId ? { ...command, meta: context(documentId) } : command,
    });
  };
  function about({ sessionKey: key }: Task): TaskAbout | undefined {
    const thread = talks.get().find((talk) => talk.key === key);
    if (!thread) return undefined;
    const { asks, used, ending, sent } = thread;
    return {
      ...(sent !== undefined && {
        outcome:
          sent === null ? msg(exampleCopy, "notSent") : msg(exampleCopy, "sentTo", { to: sent }),
      }),
      ...(asks && { asksBefore: [msg(exampleCopy, "sending")] }),
      ...(used !== undefined && { used }),
      ...(ending === "limit" && {
        limitAction: { label: msg(exampleCopy, "raise"), run: () => client.raise(key) },
      }),
    };
  }
  return {
    ...client,
    chat,
    dispatch,
    about,
    /** The report that messages of the open conversation are about, and what the last one said. */
    current() {
      const key = open ?? "";
      const items = [...(chats.get(key)?.getState().transcript.items.values() ?? [])];
      const last = items.findLast(({ kind }) => kind === "prompt");
      return { documentId: targets.get(key), asked: last && textOf(last.content) };
    },
    /** The report that a conversation is about. */
    documentOf: (key: string) =>
      targets.get(key) ?? talks.get().find((thread) => thread.key === key)?.documentId,
    threads: conversations,
    dispose() {
      closeChats();
      client.dispose();
    },
  };
}
export type ExampleClient = ReturnType<typeof createExampleClient>;
