import { createHash } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { jsonEqual, stableStringify, systemIds } from "@keel-kit/base";
import {
  applyDocument,
  applyWithReceipt,
  contentAt,
  DocumentFailures,
  type DocumentOperation,
  DocumentOperationSchema,
  DocumentOutputSchema,
  DocumentReceiptSchema,
  type DocumentReceipts,
  type DocumentResult,
  type DocumentState,
  DocumentStateSchema,
  type DocumentStore,
  documentStatus,
  type Library,
  operationFor,
  proposeEdit,
  type ResumeKey,
  type ResumeState,
  ResumeStateSchema,
  readDocumentDelta,
  replace,
  resumeKey,
  revisionNumber,
  type Task,
  TaskSchema,
} from "@keel-kit/documents";
import { sqliteLogMigration } from "@keel-kit/event-log-sqlite";
import { err, ok } from "@keel-kit/result";
import { migrate, transaction } from "@keel-kit/sqlite-kit";
import { z } from "zod";
import { newTask, type Seed } from "./fixture.ts";
import {
  type Checkpoint,
  checkpointBase,
  defaults,
  type ExampleRequest,
  SettingsSchema,
} from "./protocol.ts";

export const prefix = "conversation";
export const unavailable = () =>
  err(DocumentFailures.make("unavailable", "This item is unavailable."));
export const forbidden = () =>
  err(DocumentFailures.make("forbidden", "This workspace is read-only."));
export const invalid = () => err(DocumentFailures.make("invalid", "Invalid request."));

type Bucket =
  | "grant"
  | "task"
  | "document"
  | "library-title"
  | "receipt"
  | "outbox"
  | "session"
  | "resume"
  | "pending"
  | "updates";
const OutboxSchema = z.object({ key: z.string(), body: DocumentOutputSchema });

/** The example authenticates a single local author. All lookups, including receipts and views, use that identity. */
export function createRepository(db: DatabaseSync, principal: string) {
  const migration = migrate(db, [
    sqliteLogMigration({ id: 1, prefix }),
    {
      id: 2,
      name: "workspace",
      up: `CREATE TABLE workspace(
     owner TEXT NOT NULL, bucket TEXT NOT NULL, id TEXT NOT NULL, data TEXT NOT NULL,
     PRIMARY KEY(owner,bucket,id)
   ) STRICT`,
    },
  ]);
  if (!migration.ok) throw new Error(migration.error.message);
  const get = db.prepare("SELECT data FROM workspace WHERE owner=? AND bucket=? AND id=?");
  const all = db.prepare("SELECT id,data FROM workspace WHERE owner=? AND bucket=? ORDER BY rowid");
  const set = db.prepare(
    "INSERT INTO workspace VALUES(?,?,?,?) ON CONFLICT(owner,bucket,id) DO UPDATE SET data=excluded.data",
  );
  const remove = db.prepare("DELETE FROM workspace WHERE owner=? AND bucket=? AND id=?");
  function read<T>(bucket: Bucket, id: string, schema: z.ZodType<T>): T | undefined {
    const row = get.get(principal, bucket, id);
    return row ? schema.parse(JSON.parse(String(row.data))) : undefined;
  }
  function list<T>(bucket: Bucket, schema: z.ZodType<T>) {
    return all
      .all(principal, bucket)
      .map((row) => ({ id: String(row.id), value: schema.parse(JSON.parse(String(row.data))) }));
  }
  function put(bucket: Bucket, id: string, value: unknown) {
    set.run(principal, bucket, id, JSON.stringify(value));
  }
  function drop(bucket: Bucket, id: string) {
    remove.run(principal, bucket, id);
  }
  const scope = read("grant", "draftScope", z.string()) ?? systemIds.next();
  put("grant", "draftScope", scope);
  function settings() {
    return read("grant", "author", SettingsSchema) ?? defaults;
  }
  const tasks = () => list("task", TaskSchema).map((row) => row.value);
  const taskFor = (sessionKey: string) => tasks().find((task) => task.sessionKey === sessionKey);
  function current(id: string) {
    return read("document", id, DocumentStateSchema);
  }
  function library(): Library {
    return {
      tasks: tasks(),
      documents: list("document", DocumentStateSchema).map(({ value }) => ({
        id: value.id,
        title: read("library-title", value.id, z.string()) ?? value.title,
        head: value.head,
        revisionNumber: revisionNumber(value, value.head),
        pending: documentStatus(value).pending,
      })),
    };
  }
  function queue(task: Task, state: DocumentState, kind: "saved" | "proposed", id: string) {
    const event = output(task, state, kind, id);
    put("outbox", event.id, { key: event.key, body: event.body });
  }
  function insert({ task, state }: Pick<Seed, "task" | "state">, published = false) {
    put("task", task.id, TaskSchema.parse(task));
    put("document", state.id, DocumentStateSchema.parse(state));
    if (published) return;
    queue(task, state, "saved", state.head);
    for (const change of state.changes) queue(task, state, "proposed", change.id);
  }
  function create(title: string): DocumentResult<Task> {
    return transaction(db, () => {
      if (settings().readonly) return forbidden();
      const seed = newTask(title, systemIds.next());
      insert(seed);
      return ok(seed.task);
    });
  }
  function rename({
    target,
    id,
    title,
  }: Extract<ExampleRequest, { op: "rename" }>): DocumentResult<void> {
    return transaction(db, () => {
      if (settings().readonly) return forbidden();
      if (target === "task") {
        const task = read("task", id, TaskSchema);
        if (!task) return unavailable();
        put("task", id, { ...task, title });
      } else {
        // A library name belongs to the reader. It cannot change a saved or approved report.
        if (!current(id)) return unavailable();
        put("library-title", id, title);
      }
      return ok();
    });
  }
  function apply(
    operation: DocumentOperation | Checkpoint,
    source: "author" | "assistant" | "concurrent" = "author",
  ): DocumentResult<DocumentState> {
    return transaction(db, () => {
      const { documentId, id } = operation;
      const state = current(documentId);
      if (!state) return unavailable();
      const receiptId = (key: string) => JSON.stringify([documentId, key]);
      const receipts: DocumentReceipts = {
        get: (key) => read("receipt", receiptId(key), DocumentReceiptSchema),
        put: (key, value) => put("receipt", receiptId(key), value),
      };
      // Never return a prior success after permissions change. Reserve new failed IDs as well.
      const denied = settings().readonly ? forbidden().error : undefined;
      const fingerprint = createHash("sha256")
        .update(stableStringify([source, operation]) ?? "")
        .digest("hex");
      return applyWithReceipt(
        state,
        receipts,
        id,
        fingerprint,
        () => {
          let candidate: unknown = operation;
          if ("delta" in operation) {
            const { delta, ...identity } = operation;
            if (identity.generation !== state.generation || identity.head !== state.head)
              return err(
                DocumentFailures.make(
                  "conflict",
                  "The report has changed. Compare the latest draft.",
                ),
              );
            candidate = { ...identity, command: readDocumentDelta(checkpointBase(state), delta) };
          }
          const parsed = DocumentOperationSchema.safeParse(candidate);
          if (!parsed.success) return invalid();
          const { command } = parsed.data;
          if ("delta" in operation && command.kind !== "edit" && command.kind !== "suggest")
            return invalid();
          if (command.kind === "propose" && source !== "assistant") {
            // A competing author may preserve their work as a proposal, without claiming a turn.
            const { change } = command;
            const group = change.groups[0];
            const local =
              group && (group.structure?.after ?? replace(state.draft, group.edits)?.report);
            if (
              !group ||
              !local ||
              !jsonEqual(change, proposeEdit(state, change.id, group.title, local))
            )
              return invalid();
          }
          const next = applyDocument(state, parsed.data);
          if (!next.ok) return next;
          const stored = DocumentStateSchema.parse(next.value);
          put("document", documentId, stored);
          const saved = next.value.head !== state.head;
          if (
            source !== "author" ||
            saved ||
            documentStatus(state).pending !== documentStatus(stored).pending
          )
            put("updates", documentId, (read("updates", documentId, z.number()) ?? 0) + 1);
          if (saved || command.kind === "propose") {
            for (const task of tasks()) {
              if (!task.documentIds.includes(documentId)) continue;
              if (command.kind === "propose")
                queue(task, next.value, "proposed", command.change.id);
              else queue(task, next.value, "saved", next.value.head);
            }
          }
          return ok(stored);
        },
        denied,
      );
    });
  }
  const documents: DocumentStore = {
    async load(id) {
      const state = current(id);
      return state ? ok(state) : unavailable();
    },
    async apply(op) {
      return apply(op);
    },
  };
  function stale(id: string) {
    const state = current(id);
    if (!state) return unavailable();
    const report = structuredClone(state.draft);
    const target =
      contentAt(report, "ranking") ??
      contentAt(report, "usage") ??
      report.blocks.find((block) => block.kind === "paragraph");
    if (!target || !("text" in target)) return invalid();
    target.text =
      target.text === "The count is provisional."
        ? "The count is being checked."
        : "The count is provisional.";
    target.marks = [];
    const result = apply(
      operationFor(state, systemIds.next(), { kind: "edit", report }),
      "concurrent",
    );
    return result.ok ? ok() : result;
  }
  function resume(key: ResumeKey): DocumentResult<ResumeState | null>;
  function resume(key: ResumeKey, state: ResumeState): DocumentResult<void>;
  function resume(key: ResumeKey, state?: ResumeState): DocumentResult<ResumeState | null | void> {
    const doc = current(key.documentId);
    if (
      !doc ||
      (key.taskId !== null &&
        !tasks().some((task) => task.id === key.taskId && task.documentIds.includes(doc.id)))
    )
      return unavailable();
    const id = resumeKey(key);
    if (state) {
      put("resume", id, state);
      return ok();
    }
    return ok(read("resume", id, ResumeStateSchema) ?? null);
  }
  function status() {
    return {
      scope,
      settings: settings(),
      updates: Object.fromEntries(list("updates", z.number()).map(({ id, value }) => [id, value])),
    };
  }
  return {
    db,
    read,
    list,
    put,
    drop,
    status,
    settings,
    library,
    taskFor,
    current,
    insert,
    create,
    rename,
    apply,
    documents,
    stale,
    resume,
    output,
    outbox: () => list("outbox", OutboxSchema),
  };
}
export type Repository = ReturnType<typeof createRepository>;

function output(task: Task, state: DocumentState, kind: "saved" | "proposed", id: string) {
  const key = task.sessionKey;
  const revisionId =
    kind === "proposed"
      ? (state.changes.find((change) => change.id === id)?.base ?? state.head)
      : id;
  const body = DocumentOutputSchema.parse({
    type: "document.output",
    documentId: state.id,
    revisionId,
    revisionNumber: revisionNumber(state, revisionId),
    ...(kind === "proposed" && { changeId: id }),
    title: state.title,
    kind,
  });
  return { id: JSON.stringify([key, state.id, kind, id]), key, body };
}
