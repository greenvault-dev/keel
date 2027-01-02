import { msg } from "@keel-kit/copy";
import { useCopy } from "@keel-kit/copy/react";
import {
  calculateWorkbook,
  type Report,
  type Workbook,
  type WorkbookCell,
  workbookEdit,
  workbookNumbers,
  workbookRange,
  workbookReferences,
} from "@keel-kit/documents";
import {
  type KeyboardEvent,
  type ReactElement,
  type ReactNode,
  type RefObject,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import type { ReportEditorProps } from "./index.ts";
import { workbookCopy } from "./workbook-copy.ts";

export { WorkbookChart } from "./workbook-chart.tsx";
export { workbookCopy } from "./workbook-copy.ts";

export interface WorkbookOptions {
  /** A sheet from makeWorkbook. The owner of the document also owns its history. */
  report: Report;
  previous?: Report | undefined;
  selection: string;
  onSelect(this: void, range: string): void;
  readOnly: boolean;
  onCommit(this: void, inputs: Readonly<Record<string, string>>): void;
  onEditing?(this: void, editing: boolean): void;
}

interface Draft {
  address: string;
  original: string;
  input: string;
}

export interface WorkbookController {
  readonly book: Workbook;
  readonly previous: Workbook | undefined;
  readonly cell: WorkbookCell;
  readonly range: string;
  readonly editing: boolean;
  readonly readOnly: boolean;
  readonly draft: Draft | undefined;
  readonly preview: WorkbookCell | undefined;
  readonly problem: string | undefined;
  readonly field: RefObject<HTMLInputElement | null>;
  readonly grid: RefObject<HTMLTableElement | null>;
  readonly marks: ReadonlyMap<string, number>;
  readonly tokens: ReturnType<typeof workbookReferences>;
  format(this: void, cell: WorkbookCell, precise?: boolean): string;
  select(this: void, range: string, focus?: boolean): void;
  start(this: void, initial?: string): void;
  type(this: void, input: string): void;
  cancel(this: void): void;
  apply(this: void): void;
  paste(this: void, text: string): boolean;
}

export interface WorkbookControlProps {
  controller: WorkbookController;
}

function focusCell(grid: HTMLTableElement | null, address: string) {
  grid?.querySelector<HTMLElement>('[data-cell="' + address + '"]')?.focus();
}

/** One controller per open sheet. The draft stays outside the document until Apply. */
export function useWorkbook(
  options:
    | WorkbookOptions
    | {
        /** A precomputed audience copy has no writer or access to the original report. */
        book: Workbook;
        readOnly: true;
        selection: string;
        onSelect(this: void, range: string): void;
      },
): WorkbookController {
  const { selection, onSelect, readOnly } = options;
  const source = "report" in options ? options : undefined;
  const report = source?.report,
    previous = source?.previous,
    onEditing = source?.onEditing,
    onCommit = source?.onCommit;
  const projected = "book" in options ? options.book : undefined;
  const copy = useCopy(workbookCopy);
  const { locale } = copy;
  const number = useMemo(() => workbookNumbers(locale), [locale]);
  const book = useMemo(() => (report ? calculateWorkbook(report) : projected), [report, projected]);
  const prior = useMemo(() => previous && calculateWorkbook(previous), [previous]);
  const [draft, setDraft] = useState<Draft>();
  const field = useRef<HTMLInputElement>(null);
  const grid = useRef<HTMLTableElement>(null);
  const preview = useMemo(() => {
    if (!draft || !report) return undefined;
    const updated = workbookEdit(report, { [draft.address]: draft.input });
    return updated && calculateWorkbook(updated)?.cells.get(draft.address);
  }, [draft, report]);
  const editing = !!draft;
  useLayoutEffect(() => {
    if (editing) field.current?.focus();
  }, [editing]);
  if (!book) throw new Error("Expected a workbook document");
  const range =
    draft?.address ??
    (workbookRange(book, selection).length ? selection.toUpperCase().replace(/\s/g, "") : "A1");
  const cell = book.cells.get(range.split(":")[0] ?? "") ?? book.cells.get("A1");
  if (!cell) throw new Error("Expected a first cell");
  const tokens = workbookReferences(draft?.input ?? cell.input);
  const marks = new Map<string, number>();
  for (const [index, token] of tokens.entries()) {
    for (const id of workbookRange(book, token.range)) marks.set(id, index % 3);
  }
  const problem = !draft
    ? undefined
    : cell.address !== draft.address || cell.input !== draft.original
      ? copy.t("moved")
      : !preview
        ? copy.t("limit")
        : preview.error
          ? copy.t(preview.error)
          : undefined;
  function type(input: string) {
    setDraft((current) => current && { ...current, input });
  }
  const finish = () => {
    setDraft(undefined);
    onEditing?.(false);
    focusCell(grid.current, cell.address);
    if (selection !== cell.address) onSelect(cell.address);
  };
  return {
    book,
    previous: prior,
    cell,
    range,
    editing,
    readOnly,
    draft,
    preview,
    problem,
    field,
    grid,
    marks,
    tokens,
    type,
    format: (value, precise = false) => (value.error ? copy.t("error") : number(value, precise)),
    select(next, focus = false) {
      const ids = workbookRange(book, next);
      const first = next.split(":")[0];
      if (!first || !ids.length) return;
      if (draft) {
        const el = field.current;
        if (!el) return;
        el.focus();
        if (!draft.input.trimStart().startsWith("=")) return;
        const pos = el.selectionStart;
        if (pos !== null && pos === el.selectionEnd) {
          const ref = tokens.find(({ from, to }) => from <= pos && pos <= to);
          if (ref) el.setSelectionRange(ref.from, ref.to);
        }
        el.setRangeText(next, el.selectionStart ?? 0, el.selectionEnd ?? 0, "end");
        type(el.value);
        return;
      }
      onSelect(next);
      if (focus) focusCell(grid.current, first);
    },
    start(initial) {
      if (readOnly || draft) return;
      setDraft({ address: cell.address, original: cell.input, input: initial ?? cell.input });
      onEditing?.(true);
    },
    cancel: finish,
    apply() {
      if (!draft || problem || readOnly || !onCommit) return;
      if (draft.input !== cell.input) onCommit({ [draft.address]: draft.input });
      finish();
    },
    paste(text) {
      if (draft || readOnly || !onCommit || !report) return false;
      const lines = text.replaceAll("\r\n", "\n").replace(/\n$/, "").split("\n");
      if (lines.length === 1 && !text.includes("\t")) {
        setDraft({ address: cell.address, original: cell.input, input: lines[0] ?? "" });
        onEditing?.(true);
        return true;
      }
      const top = book.rows.findIndex((row) => row.includes(cell.address));
      const left = book.rows[top]?.indexOf(cell.address) ?? -1;
      const inputs: Record<string, string> = {};
      const width = lines[0]?.split("\t").length;
      for (const [dy, line] of lines.entries()) {
        const values = line.split("\t");
        if (values.length !== width) return false;
        for (const [dx, value] of values.entries()) {
          const id = book.rows[top + dy]?.[left + dx];
          if (!id) return false;
          inputs[id] = value;
        }
      }
      const updated = workbookEdit(report, inputs);
      const checked = updated && calculateWorkbook(updated);
      if (!checked || Object.keys(inputs).some((id) => checked.cells.get(id)?.error)) return false;
      onCommit(inputs);
      return true;
    },
  };
}

function FormulaText({ controller: c }: WorkbookControlProps) {
  const copy = useCopy(workbookCopy);
  const input = c.cell.input;
  let next = 0;
  const words = c.tokens.map(({ from, to, range }, index) => {
    const text = input.slice(next, from);
    next = to;
    return (
      <span key={from}>
        {text}
        <button
          type="button"
          className="ui-wb-link"
          data-ref={index % 3}
          disabled={!workbookRange(c.book, range).length}
          aria-label={copy.t("follow", { range })}
          onClick={() => c.select(range, true)}
        >
          {input.slice(from, to)}
        </button>
      </span>
    );
  });
  return (
    <span className="ui-wb-raw">
      {words}
      {input.slice(next) || (!input && copy.t("empty"))}
    </span>
  );
}

/** Inspect references or edit the raw input. Preview never changes the chart or other stored cells. */
export function FormulaBar({
  controller: c,
  children,
}: WorkbookControlProps & { children?: ReactNode }): ReactElement {
  const copy = useCopy(workbookCopy);
  const { cell, preview, draft, problem, format } = c;
  const message = useId();
  const shown = preview ?? cell;
  const precise = format(shown, true);
  const differs = precise !== format(shown);
  const error = problem ?? (!draft && cell.error ? copy.t(cell.error) : undefined);
  const edit = copy.t("edit", { address: cell.address });
  const expression = shown.explanation;
  return (
    <div className="ui-wb-formula" data-problem={!!error}>
      <div className="ui-wb-line">
        <strong className="ui-wb-address">{c.range}</strong>
        <i aria-hidden="true">ƒx</i>
        {draft ? (
          <>
            <input
              ref={c.field}
              aria-label={copy.t("formula", { address: cell.address })}
              autoComplete="off"
              autoCapitalize="off"
              spellCheck={false}
              aria-describedby={message}
              aria-invalid={!!problem}
              value={draft.input}
              readOnly={c.readOnly}
              onChange={(event) => c.type(event.target.value)}
              onKeyDown={(event) => {
                if (event.nativeEvent.isComposing) return;
                if (event.key !== "Enter" && event.key !== "Escape") return;
                event.stopPropagation();
                event.preventDefault();
                if (event.key === "Enter") c.apply();
                else c.cancel();
              }}
            />
            <button type="button" className="ui-wb-command" onClick={c.cancel}>
              {copy.t("cancel")}
            </button>
            <button
              type="button"
              className="ui-wb-command"
              data-primary
              disabled={!!problem || c.readOnly}
              onClick={c.apply}
            >
              {copy.t("apply")}
            </button>
          </>
        ) : (
          <>
            <FormulaText controller={c} />
            {cell.input.startsWith("=") && !error && (
              <output className="ui-wb-precise">{precise}</output>
            )}
            {!c.readOnly && (
              <button type="button" className="ui-wb-command" onClick={() => c.start()}>
                {edit}
              </button>
            )}
          </>
        )}
      </div>
      {draft && (
        <div className="ui-wb-preview">
          {copy.t("current")} <strong>{format(cell, true) || copy.t("empty")}</strong> →{" "}
          {copy.t("preview")}{" "}
          <strong>{problem ? copy.t("error") : precise || copy.t("empty")}</strong>
        </div>
      )}
      {children}
      <div className="ui-wb-expression" id={message} role="status">
        {error ||
          (expression ? (
            <>
              {expression} {differs ? "≈" : "="} {precise}
            </>
          ) : null)}
      </div>
    </div>
  );
}
export interface WorkbookGridProps extends WorkbookControlProps {
  Menu?: ReportEditorProps["Menu"];
  selectionAction?:
    | { id: string; label: import("@keel-kit/copy").Label; run: () => void }
    | undefined;
}

function copyValues(c: WorkbookController, selected: Set<string>) {
  return c.book.rows
    .flatMap((row) => {
      const ids = row.filter((id) => selected.has(id));
      return ids.length
        ? [
            ids
              .map((id) => {
                const cell = c.book.cells.get(id);
                return cell ? c.format(cell) : "";
              })
              .join("\t"),
          ]
        : [];
    })
    .join("\n");
}

/** Shift extends a selection from its first cell. A menu command offers the same action by click. */
export function WorkbookGrid({
  controller: c,
  Menu,
  selectionAction,
}: WorkbookGridProps): ReactElement {
  const copy = useCopy(workbookCopy);
  const selected = new Set(workbookRange(c.book, c.range));
  const [extend, setExtend] = useState(false);
  const [pasteFailed, failPaste] = useState(false);
  const origin = useRef<string | null>(null);
  const rows = c.book.rows;
  const active = c.cell.address;
  const end = c.range.split(":")[1] ?? active;
  const commands: Parameters<NonNullable<typeof Menu>>[0]["items"] = [
    ...(!c.readOnly && !c.editing
      ? [
          {
            id: "edit",
            label: msg(workbookCopy, "edit", { address: active }),
            run: () => c.start(),
          },
        ]
      : []),
    ...(selectionAction && !c.editing ? [selectionAction] : []),
    { id: "copy-values", label: msg(workbookCopy, "copy"), copy: copyValues(c, selected) },
    ...(!c.editing
      ? [{ id: "range", label: msg(workbookCopy, "selectRange"), run: () => setExtend(true) }]
      : []),
  ];
  function choose(id: string, shift: boolean) {
    failPaste(false);
    setExtend(false);
    if ((shift || extend) && active !== id && !c.editing) {
      c.select(active + ":" + id);
      focusCell(c.grid.current, id);
    } else c.select(id, true);
  }
  function handleKey(event: KeyboardEvent<HTMLTableCellElement>, row: number, column: number) {
    if (event.nativeEvent.isComposing) return;
    const { key, shiftKey } = event;
    const id = rows[row]?.[column];
    if (!id) return;
    if (key === "Escape") {
      setExtend(false);
      if (c.editing) c.cancel();
      else choose(active, false);
    } else if (c.editing) {
      if (key !== "Enter" && key !== " ") return;
      c.select(id);
    } else if (key === "F2" || key === "Enter" || key === "Backspace" || key === "Delete") {
      if (c.readOnly) return;
      c.start(key === "Backspace" || key === "Delete" ? "" : undefined);
    } else if (key.startsWith("Arrow") || key === "Home" || key === "End") {
      const y = key === "ArrowUp" ? row - 1 : key === "ArrowDown" ? row + 1 : row;
      const x =
        key === "ArrowLeft"
          ? column - 1
          : key === "ArrowRight"
            ? column + 1
            : key === "Home"
              ? 0
              : key === "End"
                ? (rows[row]?.length ?? 0) - 1
                : column;
      const next = rows[y]?.[x];
      if (next) choose(next, shiftKey);
    } else if (key.length === 1 && !event.metaKey && !event.ctrlKey && !event.altKey && !c.readOnly)
      c.start(key);
    else return;
    event.preventDefault();
    event.stopPropagation();
  }
  const body = (
    <span className="ui-wb-scroller">
      <table
        className="ui-wb-grid"
        role="grid"
        ref={c.grid}
        aria-label={copy.t("workbook")}
        aria-readonly={c.readOnly}
        aria-multiselectable
      >
        <thead>
          <tr>
            <th aria-hidden="true" />
            {rows[0]?.map((id) => (
              <th
                scope="col"
                key={id}
                data-active={id.replace(/\d+$/, "") === active.replace(/\d+$/, "")}
              >
                {id.replace(/\d+$/, "")}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((row, y) => (
            <tr key={row[0]}>
              <th scope="row" data-active={row.includes(active)}>
                {y + 1}
              </th>
              {row.map((id, x) => {
                const cell = c.book.cells.get(id);
                if (!cell) return null;
                const shown = c.format(cell);
                const title = cell.error
                  ? copy.t(cell.error)
                  : c.format(cell, true) || copy.t("empty");
                return (
                  <td
                    key={id}
                    role="gridcell"
                    tabIndex={end === id ? 0 : -1}
                    data-cell={id}
                    title={title}
                    aria-label={id + " " + (cell.error ? title : shown || title)}
                    data-numeric={typeof cell.value === "number"}
                    data-ref={c.marks.get(id)}
                    data-active={active === id}
                    aria-selected={selected.has(id)}
                    aria-invalid={!!cell.error}
                    onKeyDown={(event) => handleKey(event, y, x)}
                    onPointerDown={(event) => {
                      origin.current =
                        event.button === 0 && event.pointerType === "mouse" && !c.editing
                          ? id
                          : null;
                      if (c.editing) event.preventDefault();
                    }}
                    onPointerEnter={(event) => {
                      const from = origin.current;
                      if (event.buttons !== 1) origin.current = null;
                      else if (from && from !== id) c.select(from + ":" + id);
                    }}
                    onClick={(event) => {
                      origin.current = null;
                      choose(id, event.shiftKey);
                    }}
                    onContextMenu={() => {
                      if (!c.editing && !selected.has(id)) choose(id, false);
                    }}
                    onDoubleClick={() => {
                      if (id === active) c.start();
                    }}
                    onCopy={(event) => {
                      event.preventDefault();
                      event.clipboardData.setData("text/plain", copyValues(c, selected));
                    }}
                    onPaste={(event) => {
                      if (c.readOnly || c.editing) return;
                      event.preventDefault();
                      const text = event.clipboardData.getData("text/plain");
                      if (text) failPaste(!c.paste(text));
                    }}
                  >
                    {shown}
                  </td>
                );
              })}
            </tr>
          ))}
        </tbody>
      </table>
    </span>
  );
  return (
    <div className="ui-wb-table">
      {Menu ? (
        <Menu
          surface="selection"
          layout="block"
          more="none"
          label={msg(workbookCopy, "selection", { range: c.range })}
          items={commands}
        >
          {body}
        </Menu>
      ) : (
        body
      )}
      {(extend || pasteFailed) && (
        <div role="status" className="ui-wb-expression">
          {copy.t(extend ? "rangeEnd" : "paste")}
        </div>
      )}
    </div>
  );
}
