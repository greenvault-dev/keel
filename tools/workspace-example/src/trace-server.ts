import { jsonEqual, systemClock, systemIds } from "@keel-kit/base";
import {
  acceptsRefresh,
  calculateWorkbook,
  calculationChanges,
  DocumentFailures,
  DocumentReferenceSchema,
  type DocumentResult,
  type DocumentState,
  DocumentStateSchema,
  type DocumentTrace,
  draftRevision,
  type OriginResolver,
  operationFor,
  presentationOf,
  type Report,
  type Revision,
  reportAt,
  revisionNumber,
  savedRevisions,
  workbookRange,
} from "@keel-kit/documents";
import { err, ok } from "@keel-kit/result";
import { transaction } from "@keel-kit/sqlite-kit";
import { z } from "zod";
import { insertCounts, projectCorrection, teamCounts } from "./correction.ts";
import { automaticAnswer } from "./look.ts";
import { type TraceAction, TraceActionSchema, type TraceSnapshot } from "./protocol.ts";
import { forbidden, invalid, type Repository, unavailable } from "./server-store.ts";

// Relationships are host records. Text, pasted markup and assistant commands cannot create them.
const Binding = z.strictObject({ source: DocumentReferenceSchema, reportRevision: z.string() });
type Link = z.output<typeof Binding>;
const Receipt = z.strictObject({
  action: TraceActionSchema,
  labels: z.array(z.string()).optional(),
  documentId: z.string(),
  revisionId: z.string(),
  generation: z.int(),
});
const changed = () =>
  err(DocumentFailures.make("conflict", "The source or draft changed. Review it again."));
const saved = (state: DocumentState, id: string) => savedRevisions(state).find((r) => r.id === id);

/** Follow the actual branch of a restored report, stopping at its last explicit insertion. */
function binding(repo: Repository, report: DocumentState, revisionId: string): Link | undefined {
  const revisions = new Map(report.revisions.map((r) => [r.id, r]));
  let revision = revisions.get(revisionId);
  const seen = new Set<string>();
  while (revision && !seen.has(revision.id)) {
    seen.add(revision.id);
    const found = repo.read("reference", revision.id, Binding);
    if (found) return found;
    revision = revisions.get(revision.parents.at(-1) ?? "");
  }
  return undefined;
}

/** Only disclose that a file freezes live values. Do not fetch a source or pass along its identity. */
export function linkedForExport(
  repo: Repository,
  target: DocumentState,
  revisionId?: string,
): boolean {
  const selected = revisionId
    ? target.revisions.find((r) => r.id === revisionId)?.report
    : target.draft;
  const source = selected && presentationOf(selected)?.source;
  const report = source ? repo.current(source.documentId) : target;
  if (!report) return false;
  const id = source?.revisionId ?? revisionId ?? report.restoredFrom ?? report.head;
  return binding(repo, report, id)?.source.mode === "link";
}

function related(repo: Repository, report: DocumentState, target: DocumentState) {
  const deck = presentationOf(target.draft);
  const id =
    target.id === report.id
      ? (report.restoredFrom ?? report.head)
      : deck?.source?.documentId === report.id
        ? deck.source.revisionId
        : undefined;
  if (!id) return undefined;
  const link = binding(repo, report, id);
  const original = link && saved(report, deck?.source?.revisionId ?? link.reportRevision);
  if (!link || !original) return undefined;
  return { link, original };
}

function projection(
  repo: Repository,
  book: DocumentState,
  report: DocumentState,
  target: DocumentState,
  selected: string[] = [],
) {
  const rel = related(repo, report, target);
  if (!rel || rel.link.source.mode !== "link") return undefined;
  const { source } = rel.link;
  const base = saved(book, source.revisionId);
  if (!base) return undefined;
  const history = repo
    .list("refresh", Receipt)
    .map((r) => r.value)
    .filter((r) => r.documentId === target.id && r.action.kind === "refresh");
  const prior = history.flatMap((r) => saved(book, r.revisionId)?.report ?? []);
  const before = saved(report, rel.link.reportRevision)?.parents.at(-1);
  const result = projectCorrection(
    base.report,
    book.draft,
    source.cells,
    target.draft,
    rel.original.report,
    selected,
    prior,
    before ? saved(report, before)?.report : undefined,
  );
  return result && { ...result, history };
}

// The status poll carries only IDs. No source titles, prompts, draft data or calculations.
export function traceStatus(repo: Repository): string[] {
  const links = repo.list("reference", Binding);
  if (!links.length || repo.settings().hideSource) return [];
  const report = repo.current("shift");
  if (!report) return [];
  const ids = related(repo, report, report) ? [report.id, "workbook"] : [];
  for (const row of repo.list(
    "presentation",
    z.object({
      taskId: z.string(),
      documentId: z.string().optional(),
      revisionId: z.string().optional(),
    }),
  )) {
    if (
      row.value.documentId === report.id &&
      row.value.revisionId &&
      binding(repo, report, row.value.revisionId)
    )
      ids.push(row.value.taskId);
  }
  return ids;
}

function unavailableTrace(): TraceSnapshot {
  return {
    trace: { problem: "unavailable", sources: [], targets: [], calculations: [] },
    sourceGeneration: 0,
    reportGeneration: 0,
  };
}

export async function readTrace(
  repo: Repository,
  resolve: OriginResolver["resolve"],
  documentId: string,
  range: string,
): Promise<DocumentResult<TraceSnapshot>> {
  if (repo.settings().hideSource) return ok(unavailableTrace());
  const book = repo.current("workbook"),
    report = repo.current("shift"),
    context = repo.current(documentId);
  if (!book || !report || !context) return ok(unavailableTrace());
  const trace: DocumentTrace = { sources: [], calculations: [], targets: [] };
  const snapshot = {
    trace,
    sourceGeneration: book.generation,
    reportGeneration: report.generation,
  };
  const current = draftRevision(book);
  const openedFromSheet = documentId === book.id;
  const relation = related(repo, report, openedFromSheet ? report : context);
  const { source } = relation?.link ?? {};
  const base = source && saved(book, source.revisionId);
  if (!openedFromSheet && !relation) return ok(unavailableTrace());
  if (source && !base) return ok(unavailableTrace());
  const sheet = calculateWorkbook(book.draft);
  if (!sheet) return ok(unavailableTrace());
  const sources = new Map<
    string,
    { doc: DocumentState; revision: Revision; details: Set<string> }
  >();
  function add(doc: DocumentState, revision: Revision | undefined, detail: string) {
    if (!revision) return;
    const key = JSON.stringify([doc.id, revision.id]);
    const item = sources.get(key) ?? { doc, revision, details: new Set<string>() };
    item.details.add(detail);
    sources.set(key, item);
  }
  if (source && base && relation) {
    trace.mode = source.mode;
    add(
      report,
      relation.original,
      documentId === report.id || openedFromSheet ? "Team table" : "Source report",
    );
    const initial = savedRevisions(report)[0];
    if (initial?.origins.length) add(report, initial, "Original report request");
    add(book, base, source.cells.join(", "));
  }
  if (openedFromSheet && source?.mode !== "link") {
    const cells = workbookRange(sheet, range);
    const named = teamCounts(book.draft, cells);
    const supported = sheet.layout.chart?.values;
    if (!supported) return ok(unavailableTrace());
    trace.insert = {
      range: named ? range : supported,
      destination: report.title,
      values: named ? Array.from(named, ([k, v]) => k + " · " + v) : [],
    };
    if (!named) trace.problem = "selection";
    else if (!insertCounts(book.draft, cells, report.draft)) trace.problem = "invalid";
  }
  if (source?.mode !== "copy" || openedFromSheet) {
    if (!current) trace.problem = "save";
    if (current)
      add(
        book,
        current,
        current.id === base?.id
          ? "Current workbook"
          : "Workbook · " + (source?.cells.join(", ") ?? range),
      );
  }
  if (source?.mode === "link" && base && relation) {
    trace.calculations = calculationChanges(base.report, book.draft, source.cells, "en");
    const candidates = [
      report,
      ...repo
        .list("document", DocumentStateSchema)
        .map((row) => row.value)
        .filter((state) => presentationOf(state.draft)?.source?.documentId === report.id),
    ];
    for (const target of candidates) {
      const ref = related(repo, report, target);
      if (ref?.link.reportRevision !== relation.link.reportRevision) continue;
      const result = projection(repo, book, report, target);
      if (!result) {
        trace.problem = "invalid";
        continue;
      }
      for (const record of result.history) {
        if (record.action.kind !== "refresh") continue;
        const used = saved(book, record.revisionId);
        if (!used) return ok(unavailableTrace());
        add(
          book,
          used,
          target.title + (record.labels?.length ? " (" + record.labels.join(", ") + ")" : ""),
        );
      }
      trace.targets.push({
        documentId: target.id,
        title: target.title,
        generation: target.generation,
        approved: target.approved.length,
        ...(result.history.some(
          (record) =>
            record.generation === target.generation &&
            record.action.kind === "refresh" &&
            reportAt(target, record.action.generation),
        ) && { canUndo: true }),
        places: result.places,
      });
    }
  }
  for (const { doc, revision, details } of sources.values()) {
    const origin = revision.origins[0];
    const prompt =
      origin && (await resolve({ documentId: doc.id, revisionId: revision.id, origin }));
    if (prompt && !prompt.ok) return ok(unavailableTrace());
    trace.sources.push({
      documentId: doc.id,
      revisionId: revision.id,
      number: revisionNumber(doc, revision.id),
      title: doc.title,
      detail: [...details].join(" · "),
      ...(prompt?.ok && { request: prompt.value.text }),
    });
  }
  return ok(repo.settings().hideSource ? unavailableTrace() : snapshot);
}

/** No client-supplied replacement text. Recheck permissions, both inputs and the target
 * before applying just the reviewed fields through the ordinary author history. */
export function updateLinks(repo: Repository, action: TraceAction): DocumentResult<string> {
  return transaction(repo.db, () => {
    const { readonly, hideSource } = repo.settings();
    if (hideSource) return unavailable();
    if (readonly) return forbidden();
    const replay = repo.read("refresh", action.operationId, Receipt);
    if (replay) return jsonEqual(action, replay.action) ? ok(replay.documentId) : invalid();
    const book = repo.current("workbook"),
      report = repo.current("shift");
    if (!book || !report) return unavailable();
    const current = draftRevision(book);
    if (
      !current ||
      book.generation !== action.sourceGeneration ||
      report.generation !== action.reportGeneration
    )
      return changed();
    let target = report;
    let next: Report | undefined;
    let link: Link | undefined;
    let labels: string[] = [];
    if (action.kind === "insert") {
      if (related(repo, report, report)?.link.source.mode === "link") return changed();
      const sheet = calculateWorkbook(current.report);
      if (!sheet) return invalid();
      const cells = workbookRange(sheet, action.range);
      next = insertCounts(current.report, cells, report.draft);
      link = {
        source: { mode: action.mode, cells, documentId: book.id, revisionId: current.id },
        reportRevision: systemIds.next(),
      };
    } else {
      const state = repo.current(action.documentId);
      if (!state || action.generation !== state.generation) return changed();
      target = state;
      if (action.kind === "undo") {
        const receipt = repo
          .list("refresh", Receipt)
          .find(
            ({ value }) => value.documentId === state.id && value.generation === state.generation,
          )?.value;
        if (receipt?.action.kind !== "refresh") return invalid();
        next = reportAt(state, receipt.action.generation);
      } else {
        const result = projection(repo, book, report, target, action.ids);
        if (!result || !acceptsRefresh(result.places, action.ids)) return invalid();
        const picked = result.places.filter((p) => action.ids.includes(p.id));
        labels = Array.from(
          Map.groupBy(picked, (p) => p.group),
          ([group, fields]) => group + " " + [...new Set(fields.map((p) => p.kind))].join(", "),
        );
        next = result.report;
      }
    }
    if (!next) return invalid();
    let stored = target;
    if (!jsonEqual(target.draft, next)) {
      const edited = repo.apply(
        operationFor(target, systemIds.next(), { kind: "edit", report: next }),
      );
      if (!edited.ok) return edited;
      stored = edited.value;
      // A completed refresh has no blur event. Resolve only statements that now
      // match the actual report table, even when prose was refreshed first.
      if (target.id === report.id && action.kind !== "insert") {
        const answer = automaticAnswer(stored, { before: target, typing: false, reviewed: true });
        if (answer) {
          const checked = repo.apply(operationFor(stored, systemIds.next(), answer));
          if (!checked.ok) throw new Error("Cannot verify refreshed statements");
          stored = checked.value;
        }
      }
    } else if (!link) return invalid();
    if (link) {
      const pinned = repo.apply(
        operationFor(stored, systemIds.next(), {
          kind: "save",
          revisionId: link.reportRevision,
          at: systemClock.now(),
        }),
      );
      if (!pinned.ok) throw new Error("Cannot save the report reference");
      repo.put("reference", link.reportRevision, link);
      stored = pinned.value;
    }
    repo.put("refresh", action.operationId, {
      action,
      labels,
      documentId: target.id,
      generation: stored.generation,
      revisionId: current.id,
    });
    return ok(target.id);
  });
}
