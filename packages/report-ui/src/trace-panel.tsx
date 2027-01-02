import { useCopy, useFormatter } from "@keel-kit/copy/react";
import type { DocumentTrace, RefreshPlace } from "@keel-kit/documents";
import { type ReactElement, useId, useState } from "react";
import { Spot } from "./spot.tsx";
import { traceCopy } from "./trace-copy.ts";

export interface TracePanelProps {
  /** An authorized projection. Never include a hidden source in this value. */
  trace: DocumentTrace;
  readOnly: boolean;
  busy: boolean;
  onOpen(this: void, documentId: string, revisionId: string | null): void;
  onInsert(this: void, mode: "link" | "copy"): void;
  onUndo?(this: void, documentId: string, generation: number): void;
  /** Revalidate these place IDs against the same source and target versions before writing. */
  onRefresh(this: void, documentId: string, ids: string[]): void;
}

type InspectProps = Pick<TracePanelProps, "trace" | "busy" | "onOpen">;
type InsertProps = Pick<TracePanelProps, "trace" | "busy" | "readOnly" | "onInsert">;
type ReviewProps = Omit<TracePanelProps, "onInsert">;

/** Each source points to the exact revision that produced the dependent work. */
export function TraceSources({ trace, busy, onOpen }: InspectProps): ReactElement | null {
  const copy = useCopy(traceCopy);
  if (trace.problem === "unavailable" || !trace.sources.length) return null;
  return (
    <section className="ui-trace-card">
      <div className="ui-trace-row">
        <h3>{copy.t("source")}</h3>
        {trace.mode && <span className="ui-trace-tag">{copy.t(trace.mode)}</span>}
      </div>
      {trace.sources.map(({ documentId, revisionId, title, number, request, detail }) => (
        <div className="ui-trace-source" key={JSON.stringify([documentId, revisionId, detail])}>
          <div className="ui-trace-row">
            <strong>{title}</strong>
            <button
              type="button"
              className="ui-trace-btn"
              aria-label={copy.t("open", { title, n: number })}
              disabled={busy}
              onClick={() => onOpen(documentId, revisionId)}
            >
              {copy.t("revision", { n: number })} ↗
            </button>
          </div>
          {detail && <span>{detail}</span>}
          {request && (
            <details>
              <summary>{copy.t("request")}</summary>
              <blockquote>{request}</blockquote>
            </details>
          )}
        </div>
      ))}
      {trace.mode === "copy" && <small>{copy.t("fixed")}</small>}
    </section>
  );
}

/** Values and expressions arrive together from the same calculation. */
export function TraceCalculations({ trace }: Pick<TracePanelProps, "trace">): ReactElement | null {
  const copy = useCopy(traceCopy);
  if (trace.problem === "unavailable" || !trace.calculations.length) return null;
  return (
    <details className="ui-trace-card">
      <summary>
        {copy.t("calculations")} · {trace.calculations.length}
      </summary>
      <table>
        <thead>
          <tr>
            <th scope="col">{copy.t("cell")}</th>
            <th scope="col">{copy.t("input")}</th>
            <th scope="col">{copy.t("before")}</th>
            <th scope="col">{copy.t("after")}</th>
          </tr>
        </thead>
        <tbody>
          {trace.calculations.map(({ address, input, before, after }) => (
            <tr key={address}>
              <th scope="row">{address}</th>
              <td>
                <code>{input}</code>
              </td>
              <td>{before}</td>
              <td>
                <strong>{after}</strong>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </details>
  );
}

export function TraceInsert({ trace, busy, readOnly, onInsert }: InsertProps): ReactElement | null {
  const copy = useCopy(traceCopy);
  const name = useId();
  const [mode, choose] = useState<"link" | "copy">("link");
  const { insert } = trace;
  if (trace.problem || !insert?.values.length || readOnly) return null;
  return (
    <section className="ui-trace-card">
      <h3>{copy.t("insert", { title: insert.destination })}</h3>
      <div>
        <strong>{insert.range}</strong> · {insert.values.join(" · ")}
      </div>
      {(["link", "copy"] as const).map((value) => (
        <label key={value} className="ui-trace-field" data-choice="">
          <input
            type="radio"
            name={name}
            checked={value === mode}
            disabled={busy}
            onChange={() => choose(value)}
          />
          <span>
            <strong>{copy.t(value === "link" ? "insertLink" : "insertCopy")}</strong>
            <small>{copy.t(value === "link" ? "offer" : "retain")}</small>
          </span>
        </label>
      ))}
      <small>{copy.t("replace")}</small>
      <button
        type="button"
        className="ui-trace-btn"
        data-primary=""
        disabled={busy}
        onClick={() => onInsert(mode)}
      >
        {copy.t(mode === "link" ? "saveLink" : "saveCopy")}
      </button>
    </section>
  );
}

interface GroupProps extends Pick<ReviewProps, "onRefresh" | "busy" | "readOnly"> {
  documentId: string;
  places: RefreshPlace[];
}

function Choices({ documentId, places, readOnly, busy, onRefresh }: GroupProps) {
  const copy = useCopy(traceCopy);
  const formatter = useFormatter();
  const available = places.filter((place) => !place.manual);
  const [selection, select] = useState<string[]>(() =>
    readOnly
      ? []
      : available.filter(({ kind }) => kind === "graphic" || kind === "value").map(({ id }) => id),
  );
  const all = available.length === selection.length;
  const canEdit = !readOnly && available.length > 0;
  const omitted = places.filter(({ id }) => !selection.includes(id));
  return (
    <div className="ui-trace-fields">
      {canEdit && available.length > 1 && (
        <button
          type="button"
          className="ui-trace-btn"
          disabled={busy}
          onClick={() => select(all ? [] : available.map(({ id }) => id))}
        >
          {copy.t(all ? "clear" : "select")}
        </button>
      )}
      {places.map(({ id, kind, before, after, manual, source }) => (
        <label className="ui-trace-field" key={id}>
          <input
            type="checkbox"
            disabled={readOnly || manual || busy}
            checked={selection.includes(id)}
            onChange={(event) =>
              select(
                event.currentTarget.checked
                  ? [...selection, id]
                  : selection.filter((item) => item !== id),
              )
            }
          />
          <span>
            <span className="ui-trace-row">
              <strong>{copy.t(kind)}</strong>
              {source !== undefined && <small>{copy.t("revision", { n: source })}</small>}
            </span>
            {before && <del>{before}</del>}
            {after && <ins>{after}</ins>}
            {manual && <small>{copy.t("manual")}</small>}
          </span>
        </label>
      ))}
      {canEdit && (
        <>
          {selection.length > 0 && omitted.length > 0 && (
            <div className="ui-trace-warning" role="status">
              {copy.t("warning", {
                places: formatter.list([...new Set(omitted.map((p) => copy.t(p.kind)))]),
              })}
            </div>
          )}
          <button
            type="button"
            className="ui-trace-btn"
            data-primary=""
            disabled={busy || !selection.length}
            onClick={() => onRefresh(documentId, selection)}
          >
            {selection.length ? copy.t("update", { n: selection.length }) : copy.t("choose")}
          </button>
        </>
      )}
    </div>
  );
}

/** Group by the host's reading order. An updated preview discards the previous checkboxes. */
export function TraceReview({
  trace,
  busy,
  readOnly,
  onOpen,
  onUndo,
  onRefresh,
}: ReviewProps): ReactElement | null {
  const copy = useCopy(traceCopy);
  if (trace.problem === "unavailable" || trace.mode === "copy" || !trace.targets.length)
    return null;
  const count = trace.targets.reduce((n, target) => n + target.places.length, 0);
  const revisions = trace.sources.map(({ documentId, revisionId }) => [documentId, revisionId]);
  return (
    <section className="ui-trace-card">
      <div className="ui-trace-row">
        <h3>{copy.t("affected")}</h3>
        {count > 0 && <span className="ui-trace-tag">{copy.t("remaining", { n: count })}</span>}
      </div>
      {trace.targets.map(({ documentId, title, places, generation, approved, canUndo }) => (
        <Spot key={documentId}>
          <div className="ui-trace-row">
            <strong>{title}</strong>
            <button
              type="button"
              className="ui-trace-btn"
              disabled={busy}
              onClick={() => onOpen(documentId, null)}
            >
              {copy.t("draft")} ↗
            </button>
          </div>
          {canUndo && onUndo && !readOnly && !trace.problem && (
            <button
              type="button"
              className="ui-trace-btn"
              disabled={busy}
              onClick={() => onUndo(documentId, generation)}
            >
              {copy.t("revert")}
            </button>
          )}
          {approved > 0 && <small>{copy.t("protected", { n: approved })}</small>}
          {!places.length && !trace.problem && <small>{copy.t("current")}</small>}
          {Array.from(
            Map.groupBy(places, (place) => place.group),
            ([group, fields]) => (
              <details key={group} className="ui-trace-group">
                <summary>
                  {group} · {copy.t("remaining", { n: fields.length })}
                </summary>
                <Choices
                  key={JSON.stringify([revisions, generation, fields, readOnly])}
                  documentId={documentId}
                  places={fields}
                  readOnly={readOnly || !!trace.problem}
                  busy={busy}
                  onRefresh={onRefresh}
                />
              </details>
            ),
          )}
        </Spot>
      ))}
      {!readOnly && <small>{copy.t("undo")}</small>}
    </section>
  );
}

/** One arrangement of the independently usable inspection and review controls. */
export function TracePanel(props: TracePanelProps): ReactElement {
  const copy = useCopy(traceCopy);
  const { problem, insert } = props.trace;
  if (problem === "unavailable") return <div role="status">{copy.t(problem)}</div>;
  return (
    <div className="ui-trace" aria-busy={props.busy}>
      {problem && (
        <div className="ui-trace-warning" role="status">
          {problem === "selection"
            ? copy.t(problem, { range: insert?.range ?? "" })
            : copy.t(problem)}
        </div>
      )}
      <TraceInsert {...props} />
      <TraceCalculations {...props} />
      <TraceReview {...props} />
      <TraceSources {...props} />
    </div>
  );
}
