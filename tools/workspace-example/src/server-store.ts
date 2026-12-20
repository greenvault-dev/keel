import type { DatabaseSync } from "node:sqlite";
import { jsonEqual, systemIds } from "@keel-kit/base";
import {
  applyDocument,
  contentAt,
  DocumentFailures,
  type DocumentOperation,
  DocumentOperationSchema,
  type DocumentResult,
  type DocumentState,
  DocumentStateSchema,
  type DocumentStore,
  type Library,
  operationFor,
  type ResumeKey,
  type ResumeState,
  ResumeStateSchema,
  type Task,
  TaskSchema,
} from "@keel-kit/documents";
import { sqliteLogMigration } from "@keel-kit/event-log-sqlite";
import { err, ok } from "@keel-kit/result";
import { migrate, transaction } from "@keel-kit/sqlite-kit";
import { z } from "zod";
import { newTask, type Seed } from "./fixture.ts";
import { defaults, OutputSchema, SettingsSchema } from "./protocol.ts";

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
  | "receipt"
  | "outbox"
  | "session"
  | "resume"
  | "pending"
  | "updates";
const OutboxSchema = z.object({ key: z.string(), body: OutputSchema });
const ReceiptSchema = z.object({ operation: DocumentOperationSchema, state: DocumentStateSchema });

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
      documents: list("document", DocumentStateSchema).map(({ value: { id, title, head } }) => ({
        id,
        title,
        head,
      })),
    };
  }
  function output(task: Task, state: DocumentState, kind: "saved" | "proposed", id: string) {
    const key = task.sessionKey;
    const body = {
      type: "document.output",
      documentId: state.id,
      revisionId: state.head,
      title: state.title,
      kind,
    };
    return { id: JSON.stringify([key, state.id, kind, id]), key, body };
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
  function apply(
    operation: DocumentOperation,
    source: "author" | "assistant" | "concurrent" = "author",
  ): DocumentResult<DocumentState> {
    return transaction(db, () => {
      const parsed = DocumentOperationSchema.safeParse(operation);
      if (!parsed.success) return invalid();
      const op = parsed.data;
      const { command, documentId } = op;
      if (command.kind === "propose" && source !== "assistant") return invalid();
      const state = current(documentId);
      if (!state) return unavailable();
      const receiptId = JSON.stringify([documentId, op.id]);
      const receipt = read("receipt", receiptId, ReceiptSchema);
      if (receipt) return jsonEqual(receipt.operation, op) ? ok(receipt.state) : invalid();
      if (settings().readonly) return forbidden();
      const next = applyDocument(state, op);
      if (!next.ok) return next;
      put("document", documentId, next.value);
      put("receipt", receiptId, { operation: op, state: next.value });
      if (source !== "author" || command.kind === "save")
        put("updates", documentId, (read("updates", documentId, z.number()) ?? 0) + 1);
      if (command.kind === "save" || command.kind === "propose") {
        for (const task of tasks()) {
          if (!task.documentIds.includes(documentId)) continue;
          if (command.kind === "save") queue(task, next.value, "saved", command.revisionId);
          else queue(task, next.value, "proposed", command.change.id);
        }
      }
      return next;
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
    const id = JSON.stringify([key.taskId, key.documentId, key.revisionId]);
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
    apply,
    documents,
    stale,
    resume,
    output,
    outbox: () => list("outbox", OutboxSchema),
  };
}
export type Repository = ReturnType<typeof createRepository>;
