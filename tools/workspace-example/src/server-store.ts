import { createHash } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { jsonEqual, stableStringify, systemClock, systemIds } from "@keel-kit/base";
import {
  applyDocument,
  applyWithReceipt,
  BaselineSchema,
  changeOutput,
  contentAt,
  type DocumentCommand,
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
  makePresentation,
  type Origin,
  operationFor,
  type Presentation,
  presentationOf,
  proposeEdit,
  type ResumeKey,
  type ResumeState,
  ResumeStateSchema,
  readDocumentDelta,
  replace,
  resultOutput,
  resumeKey,
  revisionNumber,
  savedRevisions,
  type Task,
  TaskSchema,
  type TaskStarted,
  TaskStartedSchema,
  workbookTable,
} from "@keel-kit/documents";
import { sqliteLogMigration } from "@keel-kit/event-log-sqlite";
import { err, ok } from "@keel-kit/result";
import { migrate, transaction } from "@keel-kit/sqlite-kit";
import { z } from "zod";
import { newTask, type Seed } from "./fixture.ts";
import { limitMigration } from "./limit.ts";
import { looked } from "./look.ts";
import { briefing } from "./presentation.ts";
import {
  type Checkpoint,
  checkpointBase,
  defaults,
  type ExampleRequest,
  SettingsSchema,
} from "./protocol.ts";
import { standaloneSlides } from "./standalone.ts";

export const prefix = "conversation";
export const unavailable = () =>
  err(DocumentFailures.make("unavailable", "This item is unavailable."));
export const forbidden = () =>
  err(DocumentFailures.make("forbidden", "This workspace is read-only."));
export const invalid = () => err(DocumentFailures.make("invalid", "Invalid request."));

type Bucket =
  | "grant"
  | "reference"
  | "refresh"
  | "task"
  | "document"
  | "library-title"
  // A task and a report that nobody has named yet.
  | "unnamed"
  | "untitled"
  | "receipt"
  | "presentation"
  | "outbox"
  | "session"
  | "messages"
  | "resume"
  // The task that a call started, and the first message that a new task has not got yet.
  | "started"
  | "first"
  // The turns of tasks whose result is kept.
  | "kept"
  // The drafts as they were when the work of a conversation began.
  | "baseline"
  // What a call sent.
  | "sent"
  // The limit of a task, once somebody has raised it.
  | "limit";
const OutboxSchema = z.object({
  key: z.string(),
  body: z.union([DocumentOutputSchema, TaskStartedSchema]),
});
const FirstSchema = z.object({ clientId: z.string(), request: z.string(), documentId: z.string() });
const PresentationReceipt = z.union([
  z.strictObject({ taskId: z.string(), documentId: z.string(), revisionId: z.string() }),
  z.strictObject({ taskId: z.string(), topic: z.string(), locale: z.string() }),
]);
const DraftsSchema = z.record(z.string(), BaselineSchema);
const BaselinesSchema = z.object({
  now: DraftsSchema,
  /** The baselines of a job that other work interrupted, kept until the job goes on. */
  parked: DraftsSchema.exactOptional(),
});
/** What a message means for the work: other work, work that comes in between, or the same work again. */
export type Beginning = "new" | "between" | "again";
export interface Handover {
  /** One call starts one task, however often it comes. */
  operationId: string;
  title: string;
  request: string;
  /** The report that the new task goes on with. */
  documentId: string;
  reads: NonNullable<Task["reads"]>;
  startedBy: Origin;
}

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
export const approvedRevisionId = (state: DocumentState) => state.approved.at(-1)?.revisionId;

/** The revision that a list of saved documents offers: the approved one, or else the last that somebody saved. What a
 * restore kept is found in the history. */
function offered(state: DocumentState): string | undefined {
  const saved = savedRevisions(state).findLast(({ reason }) => reason?.kind !== "kept");
  return approvedRevisionId(state) ?? saved?.id;
}

/** Who changes a report. */
type Source = "author" | "assistant" | "concurrent";
const receiptId = (documentId: string, key: string) => JSON.stringify([documentId, key]);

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
    limitMigration(3),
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
  /** The task that this call started. */
  function startedBy(operationId: string): Task | undefined {
    return read("task", read("started", operationId, z.string()) ?? "", TaskSchema);
  }
  /** Notes how the reports of a task read now that work on them begins. What the author writes from here on stays the
   * author's, also when the assistant reads it later, and through a stop or a restart. */
  function begins(task: Task, how: Beginning) {
    const known = read("baseline", task.sessionKey, BaselinesSchema);
    const drafts = Object.fromEntries(
      task.documentIds.flatMap((id) => {
        const state = current(id);
        return state ? [[id, { generation: state.generation, report: state.draft }]] : [];
      }),
    );
    const last = known?.parked ?? known?.now;
    const next =
      how === "again" && last
        ? { now: last }
        : { now: drafts, ...(how === "between" && last && { parked: last }) };
    put("baseline", task.sessionKey, next);
  }
  const since = (sessionKey: string, documentId: string) =>
    read("baseline", sessionKey, BaselinesSchema)?.now[documentId];
  /** Makes the task for a job that a conversation hands over, with its first message and the row that leads there. */
  function start(job: Handover): DocumentResult<Task> {
    const { operationId, title: name, request, documentId, reads, startedBy: origin } = job;
    return transaction(db, () => {
      if (settings().readonly) return forbidden();
      const known = startedBy(operationId);
      if (known) return ok(known);
      const id = systemIds.next();
      const names = tasks().map((task) => task.title);
      let title = name;
      for (let n = 2; names.includes(title); n++) title = name + " " + n;
      const task: Task = {
        id,
        title,
        sessionKey: id,
        documentIds: [documentId],
        startedBy: origin,
        reads,
      };
      put("task", id, TaskSchema.parse(task));
      put("started", operationId, id);
      // The job began when the person asked for it.
      const asked = since(origin.sessionKey, documentId);
      if (asked) put("baseline", id, { now: { [documentId]: asked } });
      else begins(task, "new");
      put("first", id, { clientId: systemIds.next(), request, documentId });
      const { sessionKey: key, turnId } = origin;
      const body: TaskStarted = { type: "task.started", taskId: id, sessionKey: id, title, turnId };
      put("outbox", JSON.stringify([key, id]), { key, body });
      return ok(task);
    });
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
  /** Creation and its receipt commit together. Even a retry has to pass today's access checks. */
  function present(
    request: Extract<ExampleRequest, { op: "present" | "standalone" }>,
  ): DocumentResult<Task> {
    return transaction(db, () => {
      if (settings().readonly) return forbidden();
      const { operationId, op: _op, ...input } = request;
      function createDeck(title: string, deck: Presentation): DocumentResult<Task> {
        const receipt = read("presentation", operationId, PresentationReceipt);
        if (receipt) {
          const { taskId, ...basis } = receipt;
          if (!jsonEqual(basis, input)) return invalid();
          const task = read("task", taskId, TaskSchema);
          return task ? ok(task) : unavailable();
        }
        const seed = newTask(title, systemIds.next(), makePresentation(deck));
        insert(seed);
        put("presentation", operationId, { taskId: seed.task.id, ...input });
        return ok(seed.task);
      }
      if (request.op === "standalone")
        return createDeck(request.topic, {
          slides: standaloneSlides(request.topic, request.locale),
        });
      const { documentId, revisionId } = request;
      const state = current(documentId);
      const revision = state && savedRevisions(state).find((item) => item.id === revisionId);
      if (!state || !revision) return unavailable();
      if (presentationOf(revision.report) || workbookTable(revision.report)) return invalid();
      const source = { documentId, revisionId, title: state.title };
      const { title, slides } = briefing(source, revision.report);
      return createDeck(title, { source, slides });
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
  /** Tells the chats what is news there. Each chat names what its own assistant did, and no chat what the author
   * suggests. A version that the author saved stands in the chats that the author opened for the report. A task that a
   * chat started has only its own job in it. What a restore keeps for recovery is no news. The history lists it. */
  function announce(state: DocumentState, command: DocumentCommand, source: Source) {
    if (source === "assistant") {
      if (command.kind === "save" && command.result) {
        const { sessionKey: key } = command.result;
        const body = resultOutput(state, command.result);
        if (body)
          put("outbox", JSON.stringify([key, state.id, body.turnId, "result"]), { key, body });
      } else if (command.kind === "propose" || command.kind === "apply") {
        const { id, origin } = command.change;
        const task = origin && taskFor(origin.sessionKey);
        if (task) queue(task, state, id);
      }
    } else if (command.kind === "save")
      for (const task of tasks())
        if (!task.startedBy && task.documentIds.includes(state.id))
          queue(task, state, command.revisionId);
  }
  function apply(
    operation: DocumentOperation | Checkpoint,
    source: Source = "author",
  ): DocumentResult<DocumentState> {
    return transaction(db, () => {
      const { documentId, id } = operation;
      const state = current(documentId);
      if (!state) return unavailable();
      const receipts: DocumentReceipts = {
        get: (key) => read("receipt", receiptId(documentId, key), DocumentReceiptSchema),
        put: (key, value) => put("receipt", receiptId(documentId, key), value),
      };
      // Never return a prior success after permissions change. Reserve new failed IDs as well.
      // The result of a task is the host's own record of what is there already.
      const keeps =
        "command" in operation && operation.command.kind === "save" && operation.command.result;
      const denied = settings().readonly && !keeps ? forbidden().error : undefined;
      const fingerprint = createHash("sha256")
        .update(stableStringify([source, operation]) ?? "")
        .digest("hex");
      return applyWithReceipt(
        state,
        receipts,
        id,
        fingerprint,
        () => {
          // Before anything else is judged: a change for an older draft is late, not wrong.
          if (operation.generation !== state.generation || operation.head !== state.head)
            return err(
              DocumentFailures.make(
                "conflict",
                "The report has changed. Compare the latest draft.",
              ),
            );
          let candidate: unknown = operation;
          if ("delta" in operation) {
            const { delta, ...identity } = operation;
            candidate = { ...identity, command: readDocumentDelta(checkpointBase(state), delta) };
          }
          const parsed = DocumentOperationSchema.safeParse(candidate);
          if (!parsed.success) return invalid();
          const { command } = parsed.data;
          if ("delta" in operation && command.kind !== "edit" && command.kind !== "suggest")
            return invalid();
          // Only the assistant edits on the author's behalf, and only a task leaves a result.
          const ownOnly = command.kind === "apply" || (command.kind === "save" && command.result);
          if (ownOnly && source !== "assistant") return forbidden();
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
          // The server alone assigns the source on creation. A later edit cannot replace or remove it.
          if (
            !!presentationOf(state.draft) !== !!presentationOf(next.value.draft) ||
            !jsonEqual(
              presentationOf(state.draft)?.source,
              presentationOf(next.value.draft)?.source,
            )
          )
            return invalid();
          const stored = DocumentStateSchema.parse(titled(looked(next.value, state, command)));
          put("document", documentId, stored);
          if (command.kind === "save" && !command.result) drop("untitled", documentId);
          announce(stored, command, source);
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
  /** The same store for the assistant, whose changes belong to a turn. */
  const forAssistant: DocumentStore = {
    load: (id) => documents.load(id),
    async apply(op) {
      return apply(op, "assistant");
    },
  };
  /** Keeps every report that a task has edited as this turn left it, once. `goesOn` counts the edits of the turns
   * before it too, because the job was the same. */
  function keep(task: Task, origin: Origin, goesOn: boolean) {
    for (const documentId of task.documentIds) {
      const state = current(documentId);
      const id = JSON.stringify([origin.sessionKey, origin.turnId, "result"]);
      const edited = state?.changes.some(
        ({ id: changeId, origin: by }) =>
          by?.sessionKey === origin.sessionKey &&
          (goesOn || by.turnId === origin.turnId) &&
          changeOutput(state, changeId)?.kind === "edited",
      );
      if (!state || !edited || read("kept", receiptId(documentId, id), z.boolean())) continue;
      const save = {
        kind: "save",
        revisionId: systemIds.next(),
        at: systemClock.now(),
        result: origin,
      } as const;
      transaction(db, () => {
        const kept = apply(operationFor(state, id, save), "assistant");
        if (!kept.ok) throw new Error(kept.error.message);
        put("kept", receiptId(documentId, id), true);
      });
    }
  }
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
    present,
    nameAfter,
    rename,
    apply,
    documents,
    forAssistant,
    queue,
    start,
    startedBy,
    begins,
    since,
    keep,
    first: () => list("first", FirstSchema),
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
