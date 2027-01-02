import { msg } from "@keel-kit/copy";
import { useCopy, useFormatter, useLabel } from "@keel-kit/copy/react";
import {
  type AudienceSlide,
  type Cell,
  type DocumentState,
  type ExportFormat,
  type ExportPlan,
  exportMime,
  hasSlides,
  type Report,
  type ReportView,
  textRuns,
  type Workbook,
  workbookTable,
} from "@keel-kit/documents";
import type { UiRegistry } from "@keel-kit/ui-contracts";
import {
  Fragment,
  type ReactElement,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { type ReportPrimitives, useReport, type VersionProps } from "./changes.tsx";
import { word } from "./copy.ts";
import { exportCopy } from "./export-copy.ts";
import { presentationCopy } from "./presentation-copy.ts";
import { SlideArt, type SlideArtProps } from "./slide-art.tsx";
import { versionLabel } from "./versions.ts";
import { FormulaBar, useWorkbook, WorkbookChart, WorkbookGrid } from "./workbook.tsx";

export { exportCopy };

/** Lay out at print size before scaling so line breaks survive the download. */
export const slidePaper = { width: 1280, height: 720 } as const;

type Renderer<R extends UiRegistry> = { ui: ReportPrimitives<R> };

export interface ExportSheetProps<R extends UiRegistry> extends VersionProps, Renderer<R> {
  /** Return the audience copy of this exact version, with the information the author needs to check it. */
  prepare(this: void, state: DocumentState, view: ReportView): Promise<ExportPlan>;
  /** Render only the selected format of the reviewed copy. Do not fetch a newer draft. */
  renderFile(this: void, plan: ExportPlan, format: ExportFormat): Promise<Uint8Array>;
}

function words(cell: Cell) {
  let offset = 0;
  return textRuns(cell).map(({ text, marks }) => {
    const value = marks.includes("em") ? <em>{text}</em> : text;
    offset += text.length;
    return (
      <Fragment key={offset}>
        {marks.includes("strong") ? <strong>{value}</strong> : value}
      </Fragment>
    );
  });
}

/** Read-only document preview and print markup. Pass the document from the audience copy. */
export function ExportDocument({ report }: { report: Report }): ReactElement {
  if (workbookTable(report) || hasSlides(report)) throw new Error("Expected an audience document");
  return (
    <article className="ui-export-document">
      {report.blocks.map((block) => {
        if (block.kind === "table")
          return (
            <table key={block.id}>
              <tbody>
                {block.rows.map((row, i) => (
                  <tr key={row.id}>
                    {row.cells.map((cell) =>
                      i === 0 ? (
                        <th key={cell.id} scope="col">
                          {words(cell)}
                        </th>
                      ) : (
                        <td key={cell.id}>{words(cell)}</td>
                      ),
                    )}
                  </tr>
                ))}
              </tbody>
            </table>
          );
        const Tag = block.kind === "heading" ? "h2" : "p";
        return <Tag key={block.id}>{words(block)}</Tag>;
      })}
    </article>
  );
}

function SheetPreview({ book, invalid }: { book: Workbook; invalid: string | undefined }) {
  const [selection, select] = useState(() => {
    if (invalid) return invalid;
    for (const cell of book.cells.values()) if (cell.input.startsWith("=")) return cell.address;
    return "A1";
  });
  const controller = useWorkbook({ book, readOnly: true, selection, onSelect: select });
  const copy = useCopy(exportCopy);
  return (
    <>
      <small>
        {copy.t("inspect")}
        {book.layout.chart && " " + copy.t("chartStyle")}
      </small>
      <FormulaBar controller={controller}>
        <WorkbookGrid controller={controller} />
      </FormulaBar>
      <WorkbookChart controller={controller} />
    </>
  );
}

type Fit = NonNullable<SlideArtProps["onProblem"]>;

function DeckPreview<R extends UiRegistry>({
  ui,
  title,
  slides,
}: Renderer<R> & { title: string; slides: readonly AudienceSlide[] }) {
  const [index, go] = useState(0);
  const copy = useCopy(exportCopy);
  const count = slides.length;
  const [problems, setProblems] = useState<ReadonlyMap<number, "overflow" | "overlap">>(new Map());
  // Keep the other pages laid out at the same width so the author learns of trouble before moving to them.
  const checks = useMemo(
    () =>
      slides.map<Fit>(
        (_, i) => (problem) =>
          setProblems((prior) => {
            if ((prior.get(i) ?? null) === problem) return prior;
            const next = new Map(prior);
            if (problem) next.set(i, problem);
            else next.delete(i);
            return next;
          }),
      ),
    [slides],
  );
  const stage = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const node = stage.current;
    if (!node) return undefined;
    const fit = () =>
      node.style.setProperty("--export-scale", String(node.clientWidth / slidePaper.width));
    fit();
    const observer = new ResizeObserver(fit);
    observer.observe(node);
    return () => observer.disconnect();
  }, []);
  useEffect(() => {
    const dialog = stage.current?.closest('[role="dialog"]');
    if (!dialog) return undefined;
    function move(e: Event) {
      if (
        !(e instanceof KeyboardEvent) ||
        e.defaultPrevented ||
        e.metaKey ||
        e.ctrlKey ||
        e.altKey ||
        e.shiftKey
      )
        return;
      if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
      e.preventDefault();
      go((i) => Math.max(0, Math.min(count - 1, i + (e.key === "ArrowLeft" ? -1 : 1))));
    }
    dialog.addEventListener("keydown", move);
    return () => dialog.removeEventListener("keydown", move);
  }, [count]);
  if (!count) return null;
  return (
    <>
      <div className="ui-export-slides" ref={stage}>
        {slides.map((slide, i) => (
          <div key={slide.id} style={{ width: slidePaper.width }} aria-hidden={i !== index}>
            <SlideArt
              title={title}
              slide={slide}
              index={i}
              count={count}
              {...(checks[i] && { onProblem: checks[i] })}
            />
          </div>
        ))}
      </div>
      <div className="ui-export-pager">
        <ui.Button
          variant="quiet"
          icon="chevron-left"
          iconOnly
          label={msg(exportCopy, "previous")}
          disabled={!index}
          onPress={() => go(index - 1)}
        />
        <span aria-live="polite">
          <ui.Text role="label" text={msg(presentationCopy, "slideOf", { n: index + 1, count })} />
        </span>
        <ui.Button
          variant="quiet"
          icon="chevron-right"
          iconOnly
          label={msg(exportCopy, "next")}
          disabled={index === count - 1}
          onPress={() => go(index + 1)}
        />
      </div>
      {Array.from(problems, ([i, problem]) => (
        <ui.Notice
          key={i}
          placement="inline"
          tone="warning"
          message={{ data: copy.t(problem === "overflow" ? "small" : "overlap", { n: i + 1 }) }}
          {...(i !== index && {
            action: { label: msg(presentationCopy, "slide", { n: i + 1 }), onPress: () => go(i) },
          })}
        />
      ))}
    </>
  );
}

function Privacy<R extends UiRegistry>({ plan, ui }: Renderer<R> & { plan: ExportPlan }) {
  const copy = useCopy(exportCopy);
  const format = useFormatter();
  const { text } = useLabel();
  const { comments, suggestions, hiddenSlides, speakerNotes, workbookNotes, documentNotes } = plan;
  const kind = plan.content.kind;
  const items = [
    ...(speakerNotes.length ? [copy.t("speaker", { n: speakerNotes.length })] : []),
    ...(hiddenSlides ? [copy.t("hidden", { n: hiddenSlides })] : []),
    ...(workbookNotes ? [copy.t("notes", { n: workbookNotes })] : []),
    ...(documentNotes ? [copy.t("private", { n: documentNotes })] : []),
    ...(comments ? [text(word("commentCount", { n: comments }))] : []),
    ...(suggestions ? [text(word("suggestionCount", { n: suggestions }))] : []),
  ];
  const title = items.length
    ? copy.t("excluded", { items: format.list(items) })
    : copy.t(kind === "slides" ? "visible" : kind === "workbook" ? "sheet" : "document");
  return (
    <details className="ui-export-privacy">
      <summary>
        <ui.Icon icon="lock" size="sm" />
        <span>{title}</span>
        <ui.Icon icon="chevron-down" size="sm" />
      </summary>
      {!!speakerNotes.length && (
        <p>
          {copy.t("slideNumbers", {
            numbers: format.list(speakerNotes.map((n) => format.count(n))),
          })}
        </p>
      )}
      {kind === "slides" && <p>{copy.t("slidePrivacy")}</p>}
      {!!workbookNotes && <p>{copy.t("bookPrivacy")}</p>}
      {(kind === "document" || comments > 0 || suggestions > 0) && <p>{copy.t("docPrivacy")}</p>}
      <p>{copy.t("history")}</p>
    </details>
  );
}

const officeWords = {
  text: "characters",
  cell: "incompatible",
  chart: "chart",
  table: "table",
  sheet: "dimensions",
  mixed: "mixed",
} as const;

function useFile(plan: ExportPlan | undefined, format: ExportFormat | undefined) {
  const copy = useCopy(exportCopy);
  if (!plan || !format) return undefined;
  const { content, officeIssue, invalidCells } = plan;
  const name = plan.filename + "." + format;
  const description =
    content.kind === "slides"
      ? copy.t("slides", { n: content.slides.length }) + " · " + copy.t("layout")
      : content.kind === "workbook"
        ? copy.t(content.book.layout.chart ? "withChart" : "workbook")
        : format === "pdf"
          ? copy.t("layout")
          : copy.t(
              content.report.blocks.some((block) => block.kind === "table") ? "withTables" : "text",
            );
  const issue =
    content.kind === "slides" && !content.slides.length
      ? copy.t("noSlides")
      : invalidCells.length
        ? copy.t("cells", { address: invalidCells[0] ?? "", n: invalidCells.length })
        : officeIssue && format !== "pdf"
          ? copy.t(officeWords[officeIssue])
          : undefined;
  return { name, description, issue };
}

function download(bytes: Uint8Array, name: string, format: ExportFormat) {
  const blob = new Blob([new Uint8Array(bytes)], { type: exportMime(format) });
  const a = document.createElement("a");
  a.download = name;
  a.href = URL.createObjectURL(blob);
  try {
    a.click();
  } finally {
    // Match the workbench's estimated grace period for the browser to start reading.
    setTimeout(() => URL.revokeObjectURL(a.href), 30_000);
  }
}

interface Prepared {
  plan: ExportPlan;
  state: DocumentState;
}

const noNotices = () => undefined;

function Prepare<R extends UiRegistry>(props: ExportSheetProps<R>) {
  const { ui, report, view, resultName, renderFile, prepare } = props;
  const [format, choose] = useState<ExportFormat>();
  const [status, set] = useState<"ready" | "busy" | "failed" | "done">("ready");
  const { text } = useLabel();
  const { state: current } = useReport(report);
  const useNotices = ui.useNotices ?? noNotices;
  const notices = useNotices();
  const active = useRef(false);
  useLayoutEffect(() => {
    active.current = true;
    return () => {
      active.current = false;
    };
  }, []);
  const [prepared, show] = useState<Prepared | "failed">();
  const [attempt, retry] = useState(0);
  function refresh() {
    show(undefined);
    set("ready");
    retry((n) => n + 1);
  }
  useEffect(() => {
    let live = true;
    async function start() {
      if (!view.revisionId && !(await report.draft.stored())) throw new Error("Draft not stored");
      const state = report.get().state;
      if (!state) throw new Error("Version unavailable");
      return { state, plan: await prepare(state, view) };
    }
    void start().then(
      (result) => {
        if (live) show(result);
      },
      () => {
        if (live) show("failed");
      },
    );
    return () => {
      live = false;
    };
  }, [report, attempt]);
  const source = prepared && prepared !== "failed" ? prepared : undefined;
  const available = source?.plan.formats;
  const selected = available?.find((f) => f === format) ?? available?.[0];
  const info = useFile(source?.plan, selected);
  const close = () => report.openLayer(null);
  const sheet = {
    open: true,
    title: msg(exportCopy, "title"),
    kind: "modal",
    size: "large",
    readable: true,
    initialFocus: "content",
    onDismiss: close,
  } as const;
  if (!source || !selected || !info)
    return (
      <ui.Sheet {...sheet}>
        {prepared ? (
          <ui.Notice
            placement="inline"
            tone="warning"
            message={msg(exportCopy, "prepareError")}
            action={{ label: msg(exportCopy, "retry"), onPress: refresh }}
          />
        ) : (
          <ui.Text text={word("loading")} />
        )}
      </ui.Sheet>
    );

  const { state, plan } = source;
  const { title, content, formats } = plan;
  const { name, description, issue } = info;
  const version = versionLabel(state, view.revisionId, { approvedId: view.approvedId, resultName });
  const stale = !view.revisionId && current?.generation !== state.generation;
  const busy = status === "busy";
  async function save(kind: ExportFormat) {
    if (busy || issue || stale) return;
    set("busy");
    try {
      const file = await renderFile(plan, kind);
      if (!active.current) return;
      if (!view.revisionId && report.get().state?.generation !== state.generation) {
        set("ready");
        return;
      }
      download(file, name, kind);
      set("done");
      if (notices) {
        close();
        notices.show({ tone: "success", message: msg(exportCopy, "started", { file: name }) });
      }
    } catch {
      if (active.current) set("failed");
    }
  }
  const action = stale ? (
    <ui.Button variant="primary" label={msg(exportCopy, "review")} onPress={refresh} />
  ) : issue ? (
    <ui.Button
      variant="primary"
      label={msg(exportCopy, content.kind === "workbook" ? "returnBook" : "back")}
      onPress={close}
    />
  ) : (
    <ui.Button
      variant="primary"
      size="lg"
      icon="download"
      busy={busy}
      disabled={busy}
      label={msg(exportCopy, "download", { format: selected.toUpperCase() })}
      onPress={() => void save(selected)}
    />
  );
  return (
    <ui.Sheet
      {...sheet}
      actions={
        <div className="ui-export-actions">
          <div className="ui-export-footer">
            {stale ? (
              <ui.Notice placement="inline" tone="warning" message={msg(exportCopy, "refresh")} />
            ) : issue ? (
              <ui.Notice placement="inline" tone="warning" message={{ data: issue }} />
            ) : status === "failed" ? (
              <ui.Notice placement="inline" tone="warning" message={msg(exportCopy, "fileError")} />
            ) : status === "done" ? (
              <ui.Notice
                placement="inline"
                tone="success"
                message={msg(exportCopy, "started", { file: name })}
              />
            ) : null}
            <div className="ui-export-row">
              <div>
                <strong>{name}</strong>
                <small>{description}</small>
              </div>
              {action}
            </div>
          </div>
        </div>
      }
    >
      <div className="ui-export">
        <p>
          {title} · {text(version)}
        </p>
        {formats.length > 1 && (
          <div className="ui-export-row">
            <ui.Segmented
              label={msg(exportCopy, "format")}
              value={selected}
              disabled={busy}
              options={formats.map((value) => ({ value, label: { data: value.toUpperCase() } }))}
              onChange={(value) => {
                const next = formats.find((f) => f === value);
                if (next) {
                  choose(next);
                  set("ready");
                }
              }}
            />
            <ui.Text
              role="label"
              text={msg(exportCopy, selected === "pdf" ? "fixed" : "editable")}
            />
          </div>
        )}
        {plan.linked && (
          <ui.Notice placement="inline" tone="warning" message={msg(exportCopy, "linked")} />
        )}
        <Privacy ui={ui} plan={plan} />
        {selected === "docx" && <ui.Text role="footnote" text={msg(exportCopy, "reflow")} />}
        {content.kind === "slides" ? (
          <DeckPreview ui={ui} title={title} slides={content.slides} />
        ) : content.kind === "workbook" ? (
          <SheetPreview book={content.book} invalid={plan.invalidCells[0]} />
        ) : (
          <ExportDocument report={content.report} />
        )}
      </div>
    </ui.Sheet>
  );
}

/** An optional browser adapter. Close and reopen for a different version, without changing the report. */
export function ExportSheet<R extends UiRegistry>(props: ExportSheetProps<R>): ReactElement {
  const { revisionId, approvedId } = props.view;
  return (
    <Prepare
      key={JSON.stringify([props.report.get().state?.id, revisionId, approvedId])}
      {...props}
    />
  );
}
