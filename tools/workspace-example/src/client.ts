import { PartSchema } from "@keel-kit/agent-contract";
import { type FetchLike, type Json, systemClock, systemIds, systemRandom } from "@keel-kit/base";
import {
  askProductFold,
  type ChatStore,
  createChatStore,
  type Draft,
  type DraftStore,
  httpTransport,
  type ProductFold,
} from "@keel-kit/chat-state";
import { browserStorage } from "@keel-kit/device/web";
import {
  DocumentFailures,
  type DocumentResult,
  DocumentStateSchema,
  type DocumentStore,
  LibrarySchema,
  type OriginResolver,
  ResumeStateSchema,
  type ResumeStore,
  SourceRequestSchema,
  type Task,
  type TaskIndex,
  TaskSchema,
} from "@keel-kit/documents";
import { createLogFeed, sseTransport } from "@keel-kit/log-stream/client";
import { err, ok } from "@keel-kit/result";
import { z } from "zod";
import {
  defaults,
  type ExampleRequest,
  type ExampleSettings,
  endpoint,
  OutputSchema,
  SettingsSchema,
  StatusSchema,
} from "./protocol.ts";

export type { ExampleSettings } from "./protocol.ts";

const localFetch: FetchLike = (input, init) => {
  const headers = new Headers(init?.headers);
  headers.set("X-Keel-Workspace", "1");
  return fetch(input, { ...init, headers });
};
const envelope = z.discriminatedUnion("ok", [
  z.object({ ok: z.literal(true), value: z.unknown().optional() }),
  z.object({ ok: z.literal(false), error: DocumentFailures.schema }),
]);
async function call<T>(request: ExampleRequest, schema: z.ZodType<T>): Promise<DocumentResult<T>> {
  try {
    const response = await localFetch(endpoint + "call", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(request),
      keepalive: request.op === "remember",
    });
    if (!response.ok)
      return err(
        DocumentFailures.make(
          response.status === 403 ? "forbidden" : "offline",
          response.status === 403
            ? "Access changed. Reload this page."
            : "Workspace unavailable. Retry the request.",
        ),
      );
    const result = envelope.parse(await response.json());
    return result.ok ? ok(schema.parse(result.value)) : result;
  } catch {
    return err(DocumentFailures.make("offline", "Cannot reach the workspace. Try again."));
  }
}
function requireValue<T>(result: DocumentResult<T>): T {
  if (!result.ok) throw new Error(result.error.message);
  return result.value;
}
const product: ProductFold = {
  prefix: "document.",
  key: (row) => row.key ?? String(row.seq),
  fold(previous, row) {
    const result = OutputSchema.safeParse(row.body);
    return result.success ? result.data : previous;
  },
};

function createDraftStore(scope: () => string): DraftStore {
  const storage = browserStorage("local");
  const cache = new Map<string, Draft>();
  const schema = z.object({ text: z.string(), attachments: z.array(PartSchema).exactOptional() });
  const id = (key: string) => "workspace:" + scope() + ":draft:" + key;
  return {
    load(key) {
      const raw = storage?.get(id(key));
      if (!raw) return cache.get(key);
      try {
        const draft = schema.parse(JSON.parse(raw));
        const attachments = draft.attachments?.filter((p) => p.type === "image");
        return { text: draft.text, ...(attachments ? { attachments } : {}) };
      } catch {
        return cache.get(key);
      }
    },
    save(key, draft) {
      cache.set(key, draft);
      storage?.set(id(key), JSON.stringify(draft));
    },
  };
}

export function createExampleClient() {
  let scope = systemIds.next();
  const drafts = createDraftStore(() => scope);
  const chats = new Map<string, ChatStore>();
  const listeners = new Set<(documentId: string) => void>();
  const permissions = new Set<() => void>();
  const sessions = new Map<string, string>();
  let settings: ExampleSettings = defaults;
  let updates: Record<string, number> | undefined;
  let disposed = false;
  let stop: (() => void) | undefined;
  function closeChats() {
    for (const store of chats.values()) store.dispose();
    chats.clear();
  }
  function configure(next: ExampleSettings) {
    if (settings.readonly === next.readonly && settings.hideSource === next.hideSource) return;
    settings = next;
    closeChats();
    for (const notify of permissions) notify();
  }
  // A document can be open independently of its conversation. Watch only permission
  // flags and asynchronous update counters, never transcript or report contents.
  let revision = 0;
  async function refresh() {
    const ticket = ++revision;
    const result = await call({ op: "status" }, StatusSchema);
    if (!result.ok || disposed || ticket !== revision) return;
    scope = result.value.scope;
    configure(result.value.settings);
    const previous = updates;
    updates = result.value.updates;
    if (previous)
      for (const [id, value] of Object.entries(updates)) {
        if (previous[id] !== value) for (const listener of listeners) listener(id);
      }
  }
  async function tick() {
    await refresh();
    if (!disposed) stop = systemClock.setTimeout(() => void tick(), 1000);
  }
  const ready = tick();

  function chat(key: string): ChatStore {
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
        : { transport: httpTransport({ fetch: localFetch, url: endpoint + "dispatch" + query }) }),
    });
    chats.set(key, store);
    return store;
  }
  function remember(task: Task) {
    for (const documentId of task.documentIds) sessions.set(documentId, task.sessionKey);
  }
  const tasks: TaskIndex = {
    async list() {
      await ready;
      const result = await call({ op: "list" }, LibrarySchema);
      if (result.ok) for (const task of result.value.tasks) remember(task);
      return result;
    },
  };
  const documents: DocumentStore = {
    load: (documentId) => call({ op: "load", documentId }, DocumentStateSchema),
    apply: (operation) => call({ op: "apply", operation }, DocumentStateSchema),
  };
  const resume: ResumeStore = {
    load: (key) => call({ op: "resume", key }, ResumeStateSchema.nullable()),
    save: (key, state) => call({ op: "remember", key, state }, z.void()),
  };
  const origins: OriginResolver = {
    resolve: (query) => call({ op: "resolve", query }, SourceRequestSchema),
  };
  const controls = {
    get: () => settings,
    subscribe(cb: () => void) {
      permissions.add(cb);
      return () => {
        permissions.delete(cb);
      };
    },
    async set(name: keyof ExampleSettings, value: boolean) {
      const next = requireValue(await call({ op: "setting", name, value }, SettingsSchema));
      revision++;
      configure(next);
    },
    async interruptSave() {
      requireValue(await call({ op: "interruptSave" }, z.void()));
    },
    async failPanel() {
      requireValue(await call({ op: "failPanel" }, z.void()));
    },
    async stale(documentId: string) {
      requireValue(await call({ op: "stale", documentId }, z.void()));
      await refresh();
    },
  };
  return {
    tasks,
    documents,
    resume,
    origins,
    chat,
    controls,
    async createTask(title: string) {
      const task = requireValue(await call({ op: "create", title }, TaskSchema));
      remember(task);
      return task;
    },
    async propose(documentId: string) {
      const key = sessions.get(documentId);
      if (!key) throw new Error("Open a task first.");
      const sent = await chat(key).send([
        { type: "text", text: "Check the draft against the latest tally and suggest changes." },
      ]);
      if (!sent.ok || sent.value.status !== "ok") throw new Error("Unable to request changes.");
    },
    subscribe(cb: (documentId: string) => void) {
      listeners.add(cb);
      return () => {
        listeners.delete(cb);
      };
    },
    dispose() {
      disposed = true;
      stop?.();
      closeChats();
      listeners.clear();
      permissions.clear();
    },
  };
}
export type ExampleClient = ReturnType<typeof createExampleClient>;
