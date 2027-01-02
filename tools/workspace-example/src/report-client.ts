import { decodeBase64url, type FetchLike, jsonEqual, systemClock, systemIds } from "@keel-kit/base";
import { storedItem } from "@keel-kit/device";
import { browserStorage } from "@keel-kit/device/web";
import {
  applyDocument,
  createDocumentDelta,
  DocumentFailures,
  type DocumentOperation,
  type DocumentResult,
  type DocumentState,
  DocumentStateSchema,
  type DocumentStore,
  type ExportFormat,
  type ExportPlan,
  LibrarySchema,
  type OriginResolver,
  planExport,
  type ReportView,
  ResumeStateSchema,
  type ResumeStore,
  SourceRequestSchema,
  type TaskIndex,
  TaskSchema,
  UnsavedDraftSchema,
  type UnsavedStore,
} from "@keel-kit/documents";
import { err, ok, resultSchema } from "@keel-kit/result";
import { z } from "zod";
import { looked } from "./look.ts";
import {
  AckSchema,
  type Checkpoint,
  type Conversation,
  checkpointBase,
  defaults,
  type ExampleRequest,
  type ExampleSettings,
  ExportPolicySchema,
  endpoint,
  NAME_LIMIT,
  SettingsSchema,
  StatusSchema,
  type TraceAction,
  TraceSnapshotSchema,
} from "./protocol.ts";

export type { ExampleSettings } from "./protocol.ts";

export const localFetch: FetchLike = (input, init) => {
  const headers = new Headers(init?.headers);
  headers.set("X-Keel-Workspace", "1");
  return fetch(input, { ...init, headers });
};
// A void result omits the value key in JSON.
const empty = z.void().optional();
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
    return resultSchema(schema, DocumentFailures.schema).parse(await response.json());
  } catch {
    return err(DocumentFailures.make("offline", "Cannot reach the workspace. Try again."));
  }
}
function requireValue<T>(result: DocumentResult<T>): T {
  if (!result.ok) throw new Error(result.error.message);
  return result.value;
}
export function createReportClient(page?: {
  tabId: string;
  stored(this: void, documentId: string): Promise<boolean>;
}) {
  let scope = systemIds.next();
  const listeners = new Set<(documentId: string) => void>();
  const creating = new Map<string, string>();
  const permissions = new Set<() => void>();
  let connected: readonly string[] = [];
  const talks = new Set<() => void>();
  let threads: readonly Conversation[] = [];
  let settings: ExampleSettings = defaults;
  let disposed = false;
  let stop: (() => void) | undefined;
  function configure(next: ExampleSettings) {
    if (jsonEqual(settings, next)) return;
    settings = next;
    for (const notify of permissions) notify();
  }
  // A checkpoint is a patch against an acknowledged generation, never a speculative one.
  // Keep the original wire representation across a lost response and a concurrent refresh.
  const confirmed = new Map<string, DocumentState>();
  /** The documents this tab is writing. Each has one write at a time. */
  const writing = new Set<string>();
  const pending = new WeakMap<DocumentOperation, { checkpoint: Checkpoint; next: DocumentState }>();
  // A document can be open independently of its conversation. Watch only the permissions
  // and the generation of each draft, never transcript or report contents.
  const announced = new Map<string, number>();
  let revision = 0;
  let lost = false;
  const saving = new Set<string>();
  async function prepare(requestId: string, documentId: string) {
    if (!page || saving.has(requestId)) return;
    saving.add(requestId);
    try {
      const success = await page.stored(documentId).catch(() => false);
      if (!disposed) await call({ op: "stored", tabId: page.tabId, requestId, success }, empty);
    } finally {
      saving.delete(requestId);
    }
  }
  async function refresh() {
    const ticket = ++revision;
    const result = await call({ op: "status", ...(page && { tabId: page.tabId }) }, StatusSchema);
    if (disposed || ticket !== revision) return;
    if (!result.ok) {
      lost = true;
      return;
    }
    // The connection is back. What could not be saved goes out with this.
    if (lost) for (const id of confirmed.keys()) for (const listener of listeners) listener(id);
    lost = false;
    scope = result.value.scope;
    configure(result.value.settings);
    if (!jsonEqual(connected, result.value.links)) {
      connected = result.value.links;
      for (const notify of permissions) notify();
    }
    // A stalled save must not stall monitoring of access, drafts or other conversations.
    for (const { requestId, documentId } of result.value.saves) void prepare(requestId, documentId);
    if (!jsonEqual(threads, result.value.threads)) {
      const names = new Map(threads.map(({ key, title }) => [key, title]));
      threads = result.value.threads;
      for (const notify of talks) notify();
      // A first request names its task, and a chat can start one. The list has to hear of both. A new task and its
      // report share one ID.
      for (const { key, title } of threads)
        if (names.size && names.get(key) !== title) for (const listener of listeners) listener(key);
    }
    for (const [id, generation] of Object.entries(result.value.generations)) {
      // A write of this tab answers for itself, so its generation is judged once that is known.
      if (writing.has(id)) continue;
      const known = Math.max(confirmed.get(id)?.generation ?? -1, announced.get(id) ?? -1);
      if (generation <= known) continue;
      announced.set(id, generation);
      if (known >= 0) for (const listener of listeners) listener(id);
    }
  }
  async function tick() {
    await refresh();
    if (!disposed) stop = systemClock.setTimeout(() => void tick(), 1000);
  }
  const ready = tick();

  const tasks: TaskIndex = {
    async list() {
      await ready;
      return call({ op: "list" }, LibrarySchema);
    },
  };
  function confirm(result: DocumentResult<DocumentState>) {
    if (result.ok && (confirmed.get(result.value.id)?.generation ?? -1) <= result.value.generation)
      confirmed.set(result.value.id, result.value);
    return result;
  }
  async function send(operation: DocumentOperation): Promise<DocumentResult<DocumentState>> {
    let write = pending.get(operation);
    const base = confirmed.get(operation.documentId);
    const { command, ...identity } = operation;
    if (!write && base && (command.kind === "edit" || command.kind === "suggest")) {
      const next = applyDocument(base, operation);
      if (next.ok) {
        write = {
          checkpoint: { ...identity, delta: createDocumentDelta(checkpointBase(base), command) },
          next: looked(next.value, base, command),
        };
        pending.set(operation, write);
      }
    }
    if (!write) return confirm(await call({ op: "apply", operation }, DocumentStateSchema));
    const ack = await call({ op: "checkpoint", checkpoint: write.checkpoint }, AckSchema);
    if (!ack.ok) return ack;
    if (ack.value.head !== write.next.head || ack.value.generation !== write.next.generation)
      return err(
        DocumentFailures.make("conflict", "The report changed. Compare the latest draft."),
      );
    return confirm(ok({ ...write.next, title: ack.value.title }));
  }
  const documents: DocumentStore = {
    async load(documentId) {
      return confirm(await call({ op: "load", documentId }, DocumentStateSchema));
    },
    async apply(operation) {
      writing.add(operation.documentId);
      const result = await send(operation);
      writing.delete(operation.documentId);
      return result;
    },
  };
  const resume: ResumeStore = {
    load: (key) => call({ op: "resume", key }, ResumeStateSchema.nullable()),
    save: (key, state) => call({ op: "remember", key, state }, empty),
  };
  const tab = browserStorage("session");
  const waiting = (documentId: string) =>
    tab && storedItem(tab, `workspace:${scope}:unsaved:${documentId}`, UnsavedDraftSchema);
  const unsaved: UnsavedStore = {
    async load(documentId) {
      // The key names the author, who is known once the host has answered.
      await ready;
      if (lost) await refresh();
      return waiting(documentId)?.load();
    },
    save(documentId, draft) {
      if (draft) waiting(documentId)?.save(draft);
      else waiting(documentId)?.clear();
    },
  };
  const origins: OriginResolver = {
    resolve: (query) => call({ op: "resolve", query }, SourceRequestSchema),
  };
  const controls = {
    get: () => settings,
    links: () => connected,
    subscribe(this: void, cb: () => void) {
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
      requireValue(await call({ op: "interruptSave" }, empty));
    },
    async failPanel() {
      requireValue(await call({ op: "failPanel" }, empty));
    },
    async stale(documentId: string) {
      requireValue(await call({ op: "stale", documentId }, empty));
      await refresh();
    },
  };
  async function createDeck(
    input:
      | Omit<Extract<ExampleRequest, { op: "present" }>, "operationId">
      | Omit<Extract<ExampleRequest, { op: "standalone" }>, "operationId">,
  ) {
    await ready;
    // Keep the same request across a lost response and a reload of this tab.
    const key =
      "workspace.presentation." +
      JSON.stringify(
        input.op === "present"
          ? [scope, input.documentId, input.revisionId]
          : [scope, input.op, input.topic, input.locale],
      );
    const receipt = tab && storedItem(tab, key, z.string());
    const operationId = creating.get(key) ?? receipt?.load() ?? systemIds.next();
    creating.set(key, operationId);
    receipt?.save(operationId);
    const task = requireValue(await call({ ...input, operationId }, TaskSchema));
    creating.delete(key);
    receipt?.clear();
    for (const listener of listeners) listener(task.id);
    return task;
  }
  type Target = Pick<
    ExampleRequest & { op: "file" },
    "documentId" | "generation" | "revisionId" | "approvedId"
  >;
  const previews = new WeakMap<ExportPlan, Target>();
  return {
    async prepareExport(this: void, state: DocumentState, view: ReportView) {
      const target: Target = {
        documentId: state.id,
        generation: state.generation,
        ...(view.revisionId && { revisionId: view.revisionId }),
        ...(view.approvedId && { approvedId: view.approvedId }),
      };
      const policy = requireValue(
        await call({ op: "exportPolicy", ...target }, ExportPolicySchema),
      );
      const plan = planExport(state, target, policy);
      previews.set(plan, target);
      return plan;
    },
    async exportFile(plan: ExportPlan, format: ExportFormat, locale: "en" | "de") {
      const target = previews.get(plan);
      if (!target) throw new Error("Missing file preview");
      const bytes = decodeBase64url(
        requireValue(await call({ op: "file", ...target, format, locale }, z.string())),
      );
      if (!bytes?.length) throw new Error("File not available");
      return bytes;
    },
    tasks,
    documents,
    resume,
    unsaved,
    origins,
    scope: () => scope,
    async trace(documentId: string, range: string) {
      await ready;
      return requireValue(await call({ op: "trace", documentId, range }, TraceSnapshotSchema));
    },
    async updateLinks(action: TraceAction) {
      const id = requireValue(await call({ op: "updateLinks", action }, z.string()));
      for (const listener of listeners) listener(id);
      await refresh();
      return id;
    },
    controls,
    async rename(
      target: Extract<ExampleRequest, { op: "rename" }>["target"],
      id: string,
      title: string,
    ) {
      requireValue(await call({ op: "rename", target, id, title }, empty));
    },
    /** Gives a task more room under the limit. */
    async raise(key: string) {
      requireValue(await call({ op: "raise", key }, empty));
      await refresh();
    },
    nameLimit: NAME_LIMIT,
    async createTask(title: string) {
      return requireValue(await call({ op: "create", title }, TaskSchema));
    },
    createPresentation(documentId: string, revisionId: string) {
      return createDeck({ op: "present", documentId, revisionId });
    },
    createStandalone(topic: string, locale: "en" | "de") {
      return createDeck({ op: "standalone", topic, locale });
    },
    conversations: {
      get: () => threads,
      subscribe(this: void, cb: () => void) {
        talks.add(cb);
        return () => {
          talks.delete(cb);
        };
      },
    },
    subscribe(this: void, cb: (documentId: string) => void) {
      listeners.add(cb);
      return () => {
        listeners.delete(cb);
      };
    },
    dispose() {
      disposed = true;
      stop?.();
      listeners.clear();
      talks.clear();
      permissions.clear();
    },
  };
}
