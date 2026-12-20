import { type FetchLike, systemClock, systemIds } from "@keel-kit/base";
import {
  applyDocument,
  createDocumentDelta,
  DocumentFailures,
  type DocumentOperation,
  type DocumentResult,
  type DocumentState,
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
import { err, ok } from "@keel-kit/result";
import { z } from "zod";
import {
  AckSchema,
  type Checkpoint,
  checkpointBase,
  defaults,
  type ExampleRequest,
  type ExampleSettings,
  endpoint,
  SettingsSchema,
  StatusSchema,
} from "./protocol.ts";

export type { ExampleSettings } from "./protocol.ts";

export const localFetch: FetchLike = (input, init) => {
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
export function createReportClient() {
  let scope = systemIds.next();
  const listeners = new Set<(documentId: string) => void>();
  const permissions = new Set<() => void>();
  const sessions = new Map<string, string>();
  let settings: ExampleSettings = defaults;
  let updates: Record<string, number> | undefined;
  let disposed = false;
  let stop: (() => void) | undefined;
  function configure(next: ExampleSettings) {
    if (settings.readonly === next.readonly && settings.hideSource === next.hideSource) return;
    settings = next;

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
  // A checkpoint is a patch against an acknowledged generation, never a speculative one.
  // Keep the original wire representation across a lost response and a concurrent refresh.
  const confirmed = new Map<string, DocumentState>();
  const pending = new WeakMap<DocumentOperation, { checkpoint: Checkpoint; next: DocumentState }>();
  function confirm(result: DocumentResult<DocumentState>) {
    if (result.ok && (confirmed.get(result.value.id)?.generation ?? -1) <= result.value.generation)
      confirmed.set(result.value.id, result.value);
    return result;
  }
  const documents: DocumentStore = {
    async load(documentId) {
      return confirm(await call({ op: "load", documentId }, DocumentStateSchema));
    },
    async apply(operation) {
      let write = pending.get(operation);
      const base = confirmed.get(operation.documentId);
      const { command, ...identity } = operation;
      if (!write && base && (command.kind === "edit" || command.kind === "suggest")) {
        const next = applyDocument(base, operation);
        if (next.ok) {
          write = {
            checkpoint: { ...identity, delta: createDocumentDelta(checkpointBase(base), command) },
            next: next.value,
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
      return confirm(ok(write.next));
    },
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
    scope: () => scope,
    sessionFor: (documentId: string) => sessions.get(documentId),
    controls,
    async rename(
      target: Extract<ExampleRequest, { op: "rename" }>["target"],
      id: string,
      title: string,
    ) {
      requireValue(await call({ op: "rename", target, id, title }, z.void()));
    },
    async createTask(title: string) {
      const task = requireValue(await call({ op: "create", title }, TaskSchema));
      remember(task);
      return task;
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

      listeners.clear();
      permissions.clear();
    },
  };
}
