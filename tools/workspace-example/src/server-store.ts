import { createHash } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { jsonEqual, stableStringify, systemIds } from "@keel-kit/base";
import {
  applyDocument,
  applyWithReceipt,
  changeOutput,
  claimValues,
  conflicts,
  contentAt,
  DocumentFailures,
  type DocumentOperation,
  DocumentOperationSchema,
  type DocumentOutput,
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
  savedRevisions,
  type Task,
  TaskSchema,
} from "@keel-kit/documents";
import { sqliteLogMigration } from "@keel-kit/event-log-sqlite";
import { err, ok } from "@keel-kit/result";
import { migrate, transaction } from "@keel-kit/sqlite-kit";
import { z } from "zod";
import { holds, sheetOf, wholeNumber, work } from "./figures.ts";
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
  // A task and a report that nobody has named yet.
  | "unnamed"
  | "untitled"
  | "receipt"
  | "outbox"
  | "session"
  | "messages"
  | "resume";
const OutboxSchema = z.object({ key: z.string(), body: DocumentOutputSchema });

/** The longest name that a text gives a task or a report. */
const NAME = 40;
/** The first words of a text that fit into a name. */
function firstWords(text: string): string {
  const [line = ""] = text.trim().split(/\n|(?<=\p{L}[.!?])\s/u);
  if (line.length <= NAME) return line.replace(/[\s.,;:!]+$/, "");
  const cut = line.slice(0, NAME + 1);
  const end = cut.search(/\s+\S*$/);
  return line.slice(0, end > 0 ? end : NAME).replace(/[\s.,;:!?–-]+$/, "");
}
/** The revision that a list of saved documents offers: the approved one, or else the last that somebody saved. What a
 * restore kept is found in the history. */
function offered(state: DocumentState): string | undefined {
  const saved = savedRevisions(state).findLast(({ reason }) => reason?.kind !== "kept");
  return state.approved.at(-1)?.revisionId ?? saved?.id;
}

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
  // Asked for every second by every tab, so it reads one number and not the whole draft.
  const generations = db.prepare(
    "SELECT id,json_extract(data,'$.generation') AS generation FROM workspace WHERE owner=? AND bucket='document'",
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
  /** The newest first. */
  function library(): Library {
    return {
      tasks: tasks().toReversed(),
      documents: list("document", DocumentStateSchema)
        .toReversed()
        .map(({ value }) => {
          const head = offered(value);
          return {
            id: value.id,
            title: read("library-title", value.id, z.string()) ?? value.title,
            head: head ?? value.head,
            // Without a saved revision the list leaves the report out.
            ...(head !== undefined && { revisionNumber: revisionNumber(value, head) }),
            ...(value.approved.length > 0 && { approved: true }),
            pending: documentStatus(value).pending,
          };
        }),
    };
  }
  /** `id` is the revision that was saved, or the change set that was made or suggested. */
  function queue(task: Task, state: DocumentState, id: string) {
    const event = output(task, state, id);
    put("outbox", event.id, { key: event.key, body: event.body });
  }
  function insert({ task, state }: Pick<Seed, "task" | "state">) {
    put("task", task.id, TaskSchema.parse(task));
    put("document", state.id, DocumentStateSchema.parse(state));
  }
  function create(title: string): DocumentResult<Task> {
    return transaction(db, () => {
      if (settings().readonly) return forbidden();
      const last = tasks().at(-1);
      // One that nobody has used yet is as good as another new one.
      if (
        last &&
        read("unnamed", last.id, z.string()) === title &&
        current(last.id)?.generation === 0
      )
        return ok(last);
      const seed = newTask(title, systemIds.next());
      insert(seed);
      put("unnamed", seed.task.id, title);
      put("untitled", seed.state.id, title);
      return ok(seed.task);
    });
  }
  /** A task that has no name yet takes the first words of its first request. */
  function nameAfter(sessionKey: string, request: string) {
    const task = taskFor(sessionKey);
    const title = firstWords(request);
    if (!task || !title || read("unnamed", task.id, z.string()) === undefined) return;
    transaction(db, () => {
      put("task", task.id, { ...task, title });
      drop("unnamed", task.id);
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
        drop("unnamed", id);
      } else {
        // A library name belongs to the reader. It cannot change a saved or approved report.
        if (!current(id)) return unavailable();
        put("library-title", id, title);
      }
      return ok();
    });
  }
  /** A report that has no name yet goes by its first words, until it is saved. */
  function titled(state: DocumentState): DocumentState {
    if (read("untitled", state.id, z.string()) === undefined) return state;
    const line = state.draft.blocks.find((block) => block.kind !== "table" && block.text.trim());
    const title = line && "text" in line ? firstWords(line.text) : "";
    return title ? { ...state, title } : state;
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
          // Only the assistant edits on the author's behalf.
          if (command.kind === "apply" && source !== "assistant") return forbidden();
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
          const stored = DocumentStateSchema.parse(titled(next.value));
          put("document", documentId, stored);
          if (command.kind === "save") drop("untitled", documentId);
          // A revision that a restore keeps for recovery is no news. The history lists it. The chat names what
          // its assistant did, and not what the author suggests.
          const made =
            command.kind === "save"
              ? command.revisionId
              : source === "assistant" && (command.kind === "propose" || command.kind === "apply")
                ? command.change.id
                : undefined;
          if (made)
            for (const task of tasks())
              if (task.documentIds.includes(documentId)) queue(task, stored, made);
          return ok(stored);
        },
        denied,
      );
    });
  }
  /** Totals and sentences that rest on changed figures and still say what the table gives need no question. The
   * assistant has read them. */
  function check(documentId: string): DocumentResult<DocumentState> {
    const state = current(documentId);
    if (!state) return unavailable();
    const sheet = sheetOf(state.draft);
    const facts = sheet && work(sheet);
    if (!facts || "bad" in facts) return ok(state);
    const total = sheet.total && wholeNumber(sheet.total.text) === facts.total && sheet.total.text;
    const groupIds = conflicts(state).filter((id) => {
      const sentences = claimValues(state, id).filter((value) => value.trim() !== total);
      return !sentences.length || holds(state.draft, sentences);
    });
    if (!groupIds.length) return ok(state);
    const command = { kind: "confirm", groupIds } as const;
    return apply(operationFor(state, systemIds.next(), command), "assistant");
  }
  const documents: DocumentStore = {
    async load(id) {
      const state = current(id);
      return state ? ok(state) : unavailable();
    },
    async apply(op) {
      const result = apply(op);
      // The assistant wrote the sentences around these figures, so it looks at them again.
      return result.ok && ["accept", "undo", "redo", "restore"].includes(op.command.kind)
        ? check(op.documentId)
        : result;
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
      generations: Object.fromEntries(
        generations.all(principal).map((row) => [String(row.id), Number(row.generation)]),
      ),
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
    nameAfter,
    rename,
    apply,
    check,
    documents,
    stale,
    resume,
    output,
    outbox: () => list("outbox", OutboxSchema),
  };
}
export type Repository = ReturnType<typeof createRepository>;

function output(task: Task, state: DocumentState, id: string) {
  const key = task.sessionKey;
  const body: DocumentOutput = changeOutput(state, id) ?? {
    type: "document.output",
    documentId: state.id,
    revisionId: id,
    revisionNumber: revisionNumber(state, id),
    title: state.title,
    kind: "saved",
  };
  return { id: JSON.stringify([key, state.id, id]), key, body };
}
