import { type OfficeIssue, officeIssue } from "./office-limits.ts";
import { documentStatus, resolveVersion, revisionNumber } from "./operations.ts";
import { audienceSlide, presentationOf, visibleSlides } from "./presentation.ts";
import type { ReportView } from "./resume.ts";
import {
  type AudienceSlide,
  type Cell,
  type DocumentState,
  isResult,
  type Report,
  ReportSchema,
} from "./schema.ts";
import { calculateWorkbook, type Workbook, workbookTable } from "./workbook.ts";

export const exportFormats = ["pdf", "docx", "xlsx"] as const;
export type ExportFormat = (typeof exportFormats)[number];
const types = {
  pdf: "application/pdf",
  docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
} satisfies Record<ExportFormat, string>;
export function exportMime(format: ExportFormat): string {
  return types[format];
}

export interface ExportPlan {
  title: string;
  /** A file stem without the suffix. */
  filename: string;
  formats: ExportFormat[];
  content:
    | { kind: "slides"; slides: AudienceSlide[] }
    | { kind: "document"; report: Report }
    | { kind: "workbook"; book: Workbook };
  /** One-based positions in the original deck. No actual notes or references. */
  speakerNotes: number[];
  hiddenSlides: number;
  documentNotes: number;
  workbookNotes: number;
  comments: number;
  suggestions: number;
  linked: boolean;
  invalidCells: string[];
  officeIssue?: OfficeIssue;
}

export interface ExportPolicy {
  /** The host knows which paragraphs are for the author only. */
  privateBlocks?: readonly string[];
  /** A live external link becomes a fixed copy. */
  linked?: boolean;
}

function stem(title: string) {
  const clean = Array.from(title.normalize("NFC"))
    .filter((ch) => ch.charCodeAt(0) >= 32 && ch.charCodeAt(0) !== 127)
    .join("")
    .replace(/[\\/:*?"<>|\u202a-\u202e\u2066-\u2069]/gu, "-")
    .trim();
  const name = Array.from(clean)
    .slice(0, 60)
    .join("")
    .replace(/^[. ]+|[. ]+$/g, "");
  return !name || /^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i.test(name) ? "Export" : name;
}

function publicReport({ blocks }: Report, excluded: ReadonlySet<string>): Report {
  let n = 0;
  const id = () => String(++n);
  const cell = ({ text, marks }: Cell): Cell => ({
    id: id(),
    text,
    marks: marks.map(({ kind, from, to }) => ({ kind, from, to })),
  });
  return ReportSchema.parse({
    blocks: blocks
      .filter((b) => !excluded.has(b.id))
      .map((b) =>
        b.kind === "table"
          ? {
              id: id(),
              kind: b.kind,
              rows: b.rows.map((r) => ({ id: id(), cells: r.cells.map(cell) })),
            }
          : { ...cell(b), kind: b.kind },
      ),
  });
}

/** Take a detached snapshot of exactly the requested version, never a suggestion preview.
 * Use only content for serialization. The remaining fields describe the handoff to the author. */
export function planExport(
  state: DocumentState,
  view: Pick<ReportView, "revisionId" | "approvedId">,
  policy: ExportPolicy = {},
): ExportPlan {
  const version = resolveVersion(state, view.revisionId ?? null, view.approvedId);
  if (!version) throw new Error("Missing export version");
  const report = ReportSchema.parse(version.report);
  const { saved, copy } = version;
  const title = copy?.rendition.title ?? state.title;
  const base = {
    title,
    filename:
      stem(title) + (saved && !isResult(saved) ? " - v" + revisionNumber(state, saved.id) : ""),
    comments: saved ? (saved.locations?.comments.length ?? 0) : state.comments.length,
    suggestions: saved ? (saved.locations?.pending.length ?? 0) : documentStatus(state).pending,
    linked: policy.linked ?? false,
    speakerNotes: [],
    hiddenSlides: 0,
    workbookNotes: 0,
    documentNotes: 0,
    invalidCells: [],
  };
  const deck = presentationOf(report);
  if (deck) {
    const slides = visibleSlides(deck.slides).map((slide, i) => ({
      ...audienceSlide(slide),
      id: String(i + 1),
    }));
    return {
      ...base,
      formats: ["pdf"],
      content: { kind: "slides", slides },
      speakerNotes: deck.slides.flatMap((slide, i) => (slide.notes.trim() ? [i + 1] : [])),
      hiddenSlides: deck.slides.length - slides.length,
    };
  }
  const sheet = workbookTable(report);
  const book = calculateWorkbook(report);
  if (sheet && book) {
    const others = report.blocks.filter((b) => b !== sheet);
    const issue = others.some((b) => b.kind !== "paragraph" || b.id !== "note")
      ? "mixed"
      : officeIssue(book);
    return {
      ...base,
      formats: ["xlsx"],
      content: { kind: "workbook", book },
      workbookNotes: others.filter((b) => b.kind === "paragraph" && b.text.trim()).length,
      invalidCells: [...book.cells.values()].filter((c) => c.error).map((c) => c.address),
      ...(issue && { officeIssue: issue }),
    };
  }
  const content = publicReport(report, new Set(policy.privateBlocks));
  const issue = officeIssue(content);
  return {
    ...base,
    formats: ["pdf", "docx"],
    content: { kind: "document", report: content },
    documentNotes: report.blocks.length - content.blocks.length,
    ...(issue && { officeIssue: issue }),
  };
}
