import { jsonEqual } from "@keel-kit/base";
import { type Label } from "@keel-kit/copy";
import { useCopy, useLabel } from "@keel-kit/copy/react";
import {
  applyDocument,
  contentAt,
  type DocumentState,
  editingSuggestion,
  operationFor,
  projectChange,
  type Report,
  resolveVersion,
  type WorkbookCell,
  workbookEdit,
  workbookTable,
} from "@keel-kit/documents";
import { uiWord } from "@keel-kit/ui-contracts";
import { type ReactElement, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { ReportChange } from "./change-list.ts";
import { useReport } from "./changes.tsx";
import type { ComparisonProps } from "./comparison.tsx";
import { word } from "./copy.ts";
import type { WorkbookPlace } from "./index.ts";
import { resolveView } from "./projection.ts";
import {
  FormulaBar,
  useWorkbook,
  WorkbookChart,
  type WorkbookController,
  type WorkbookControlProps,
  WorkbookGrid,
  workbookCopy,
} from "./workbook.tsx";

export interface WorkbookDocumentProps extends WorkbookPlace {
  /** Gives the host the selection for a request about the active draft. */
  onSelection?: ((documentId: string, range: string) => void) | undefined;
}

interface Difference {
  current: WorkbookCell;
  prior: WorkbookCell;
  input: boolean;
}

function differences({ book, previous }: WorkbookController): Difference[] {
  if (!previous) return [];
  const result: Difference[] = [];
  for (const current of book.cells.values()) {
    const prior = previous.cells.get(current.address);
    if (!prior) continue;
    const input = prior.input !== current.input;
    if (input || prior.value !== current.value || prior.error !== current.error)
      result.push({ current, prior, input });
  }
  return result;
}

/** Show the cells written and the consequences of those writes separately. */
export function WorkbookReview({
  controller: c,
  preview,
}: WorkbookControlProps & { preview?: boolean }): ReactElement {
  const { text } = useLabel();
  const copy = useCopy(workbookCopy);
  const changes = differences(c);
  const inputs = changes.filter((d) => d.input);
  const results = changes.filter(
    ({ input, prior, current }) =>
      !input || prior.input.startsWith("=") || current.input.startsWith("="),
  );
  const row = ({ prior, current }: Difference, input: boolean) => {
    const address = current.address;
    const value = (cell: WorkbookCell) =>
      input ? cell.input || copy.t("empty") : c.format(cell, true);
    return (
      <tr key={address} data-current={address === c.cell.address || undefined}>
        <th scope="row">
          <button
            type="button"
            className="ui-wb-command"
            disabled={c.editing}
            onClick={() => c.select(address, true)}
          >
            {address}
          </button>
        </th>
        <td>{value(prior)}</td>
        <td>{value(current)}</td>
      </tr>
    );
  };
  return (
    <div className="ui-wb-review">
      <strong>
        {text(word("changeSummary", { inputs: inputs.length, results: results.length }))}
      </strong>
      {[inputs, results].map(
        (list, i) =>
          list.length > 0 && (
            <table key={i}>
              <thead>
                <tr>
                  <th scope="col">{text(word(i === 0 ? "sheetInputs" : "recalculated"))}</th>
                  <th scope="col">{copy.t("before")}</th>
                  <th scope="col">{copy.t(preview ? "preview" : "after")}</th>
                </tr>
              </thead>
              <tbody>{list.map((item) => row(item, i === 0))}</tbody>
            </table>
          ),
      )}
    </div>
  );
}

function note(report: Report) {
  return contentAt(report, "note")?.text;
}

/** The same independent parts in revision history, without a writer or a chat. */
export function WorkbookComparison({
  before,
  after,
  beforeLabel,
  afterLabel,
}: ComparisonProps): ReactElement {
  const { text } = useLabel();
  const [range, select] = useState("A1");
  const controller = useWorkbook({
    report: after,
    previous: before,
    selection: range,
    onSelect: select,
    readOnly: true,
    onCommit: () => {},
  });
  return (
    <div className="ui-wb-document">
      {beforeLabel && afterLabel && (
        <strong>
          {text(beforeLabel)} → {text(afterLabel)}
        </strong>
      )}
      <WorkbookReview controller={controller} />
      <div>
        <FormulaBar controller={controller}>
          <WorkbookGrid controller={controller} />
        </FormulaBar>
      </div>
      <WorkbookChart controller={controller} />
      {note(before) !== note(after) && (
        <div>
          <p>
            {text(word("earlierNote"))} · {note(before)}
          </p>
          <p>
            {text(word("currentNote"))} · {note(after)}
          </p>
        </div>
      )}
    </div>
  );
}

// Project through the same command that would run. Comparing an old saved revision instead
// would attribute unrelated typing and other changes to this edit.
function otherSide(state: DocumentState, change: ReportChange): Report | undefined {
  const groupId = change.id;
  if (change.status === "open") {
    const preview = projectChange(state, groupId, [], change.outdated);
    return preview.ok ? preview.value.report : undefined;
  }
  if (change.status === "rejected" || change.blocked) return undefined;
  const outcome = applyDocument(
    state,
    operationFor(state, "compare", { kind: change.status === "undone" ? "redo" : "undo", groupId }),
  );
  return outcome.ok ? outcome.value.draft : undefined;
}

function WorkbookBody({
  place,
  state,
  value,
  saved,
  stale,
}: {
  place: WorkbookDocumentProps;
  state: DocumentState;
  value: Report;
  saved: boolean;
  stale: boolean;
}) {
  const { report, view, onView, ids, Menu, ChangeCard, onSource, onSelection } = place;
  const { text } = useLabel();
  const now = useReport(report);
  const [message, tell] = useState<Label>();
  const [compare, setCompare] = useState(false);
  const [hidden, hide] = useState<string>();
  const [requested, request] = useState<string>();
  const focus = now.focus?.kind === "change" ? now.focus.id : undefined;
  const draft = !saved && view.pane !== "preview";
  const readOnly = !!place.readOnly || !draft || stale;
  const reviewing = view.mode === "reviewing" && draft;
  const manual = editingSuggestion(state);
  const latest = now.changes.find((ch) => ch.status !== "rejected");
  const [seen, track] = useState(latest?.id);
  if (seen !== latest?.id) {
    track(latest?.id);
    request(undefined);
    hide(undefined);
    setCompare(false);
  }
  const change = draft
    ? (now.changes.find((ch) => ch.id === (focus ?? requested)) ?? latest)
    : undefined;
  const expanded = change && hidden !== change.id;
  const pending = change?.status === "open";
  const projected = useMemo(
    () => (expanded && change ? otherSide(state, change) : undefined),
    [state, change, expanded],
  );
  const last = resolveVersion(state, state.head)?.report;
  const differs = !!(draft && last && !jsonEqual(last, value));
  const baseline = compare && differs ? last : pending ? undefined : projected;
  const selection = view.cells ?? view.selection?.id ?? "A1";
  const select = (cells: string) => {
    const id = cells.split(":")[0];
    if (!id) return;
    const range = { id, from: 0, to: 0 };
    report.select(range);
    onView({ ...view, cells, selection: range, focus: "editor" });
  };
  function commit(inputs: Readonly<Record<string, string>>) {
    if (readOnly) return;
    const updated = workbookEdit(value, inputs);
    if (!updated) {
      tell(word("sheetFailure"));
      return;
    }
    if (updated === value) return;
    tell(undefined);
    void report.draft
      .command(
        reviewing
          ? {
              kind: "suggest",
              id: manual?.id ?? ids.next(),
              title: text(word("suggest")),
              report: updated,
            }
          : { kind: "edit", report: updated },
      )
      .then((ok) => {
        if (!ok) tell(word("sheetFailure"));
      });
  }
  const c = useWorkbook({
    report: value,
    previous: baseline,
    selection,
    readOnly,
    onSelect: select,
    onCommit: commit,
  });
  const box = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (draft) onSelection?.(state.id, c.range);
  }, [state.id, c.range, onSelection, draft]);
  useLayoutEffect(() => {
    const target = now.target?.[0];
    if (!draft || !target || c.editing) return;
    const matching = now.changes.find((ch) => ch.edits.some((e) => e.range?.id === target.id));
    if (matching) {
      request(matching.id);
      hide(undefined);
      setCompare(false);
    }
    if (c.book.cells.has(target.id)) select(target.id);
    report.arrived();
    box.current?.scrollIntoView({ block: "nearest" });
  }, [now.target, draft, c.editing]);
  const step = (redo: boolean, id?: string) => {
    if (readOnly || c.editing) return;
    void (redo ? report.redo(id) : report.undo(id)).then((answer) => {
      tell(answer.ok ? answer.said : answer.reason);
      if (answer.ok) setCompare(false);
    });
  };
  const memo = note(value);
  const undone = change?.status === "undone";
  return (
    <div
      className="ui-wb-document"
      onKeyDown={(e) => {
        if (
          readOnly ||
          c.editing ||
          e.defaultPrevented ||
          e.target instanceof HTMLTextAreaElement ||
          e.target instanceof HTMLInputElement
        )
          return;
        if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "z") {
          e.preventDefault();
          step(e.shiftKey);
        }
      }}
    >
      {reviewing && (
        <div className="ui-wb-actions">
          <span>{text(word(stale ? "stale" : "sheetSuggest"))}</span>
          <button
            className="ui-wb-command"
            type="button"
            onClick={() => onView({ ...view, mode: "editing" })}
          >
            {text(word("switchEditing"))}
          </button>
        </div>
      )}
      <div ref={box}>
        <FormulaBar controller={c}>
          <WorkbookGrid controller={c} Menu={Menu} />
        </FormulaBar>
      </div>
      {message && <div role="status">{text(message)}</div>}
      {draft && (differs || (!readOnly && (now.canUndo || now.canRedo))) && (
        <div className="ui-wb-actions">
          <div>
            {!readOnly && (now.canUndo || now.canRedo) && (
              <>
                <button
                  type="button"
                  className="ui-wb-command"
                  disabled={c.editing || !now.canUndo}
                  onClick={() => step(false)}
                >
                  {text(uiWord("undo"))}
                </button>
                <button
                  type="button"
                  className="ui-wb-command"
                  disabled={c.editing || !now.canRedo}
                  onClick={() => step(true)}
                >
                  {text(uiWord("redo"))}
                </button>
              </>
            )}
          </div>
          {differs && (
            <button type="button" className="ui-wb-command" onClick={() => setCompare(!compare)}>
              {text(word(compare ? "closeReview" : "originalValues"))}
            </button>
          )}
        </div>
      )}
      {change && !(compare && differs) && (
        <div className="ui-wb-impact">
          <div className="ui-wb-actions">
            <strong>
              {text(
                undone
                  ? word("sheetUndone")
                  : change.status === "edited"
                    ? word("sheetEdited", { name: text(change.title) })
                    : change.title,
              )}
            </strong>
            <div>
              <button
                type="button"
                className="ui-wb-command"
                aria-expanded={!!expanded}
                onClick={() => hide(expanded ? change.id : undefined)}
              >
                {text(word(expanded ? "sheetHide" : "sheetShow"))}
              </button>
              {!pending && !readOnly && !change.blocked && (
                <button
                  type="button"
                  className="ui-wb-command"
                  disabled={c.editing}
                  onClick={() => step(undone, change.id)}
                >
                  {text(word(undone ? "sheetRedo" : "sheetUndo"))}
                </button>
              )}
            </div>
          </div>
          {expanded && change.blocked && <div>{text(change.blocked)}</div>}
          {expanded && pending && (
            <>
              {change.outdated && <div>{text(word("sheetConflict"))}</div>}
              <ChangeCard
                id={change.id}
                report={report}
                readOnly={readOnly || c.editing}
                {...(onSource && { onSource })}
              />
            </>
          )}
        </div>
      )}
      {baseline && <WorkbookReview controller={c} />}
      {pending && projected && !baseline ? (
        <Proposed before={state.draft} after={projected} current={c} />
      ) : (
        <WorkbookChart controller={c} />
      )}
      {memo !== undefined && (
        <label className="ui-wb-note">
          {text(word("sheetNote"))}
          <textarea
            rows={2}
            readOnly={readOnly}
            value={memo}
            onChange={(event) => commit({ note: event.currentTarget.value })}
          />
        </label>
      )}
    </div>
  );
}

function Proposed({
  before,
  after,
  current,
}: {
  before: Report;
  after: Report;
  current: WorkbookController;
}) {
  const c = useWorkbook({
    report: after,
    previous: before,
    selection: current.range,
    onSelect: (range) => current.select(range, true),
    readOnly: true,
    onCommit: () => {},
  });
  const changed = !jsonEqual(current.book.chart?.points ?? [], c.book.chart?.points ?? []);
  return (
    <>
      <WorkbookReview controller={c} preview />
      <WorkbookChart controller={changed ? c : current} preview={changed} />
    </>
  );
}

/** Default binding for createReportUi. All decisions and writes stay on the same document. */
export function WorkbookDocument(props: WorkbookDocumentProps): ReactElement {
  const { state, rejectedInput } = useReport(props.report);
  const version = state && resolveView(state, props.view);
  if (!state || !version || !workbookTable(version.report)) return <></>;
  const saved = !!version.saved;
  return (
    <WorkbookBody
      key={version.saved?.id ?? state.id}
      place={props}
      state={state}
      value={(!saved && rejectedInput) || version.report}
      saved={saved}
      stale={version.projection === null}
    />
  );
}
