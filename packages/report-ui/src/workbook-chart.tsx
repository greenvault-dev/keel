import { useCopy } from "@keel-kit/copy/react";
import type { WorkbookChart as Series, Workbook } from "@keel-kit/documents";
import { type ReactElement, useState } from "react";
import type { WorkbookController, WorkbookControlProps } from "./workbook.tsx";
import { workbookCopy } from "./workbook-copy.ts";

interface Limits {
  minimum: number;
  limit: number;
}
interface PlotProps extends WorkbookControlProps {
  source: Workbook;
  data: Series;
  bounds: Limits;
  title: string;
  selected: string | undefined;
}

/** Never size the series by the available space left over after drawing labels. */
function Plot({ controller: c, source, data, bounds, title, selected }: PlotProps) {
  const copy = useCopy(workbookCopy);
  const { minimum, limit } = bounds;
  const span = limit - minimum;
  const zero = (-minimum / span) * 100;
  const scale = (value: number) => ((value - minimum) / span) * 100;
  const axis = copy.t("axis", { low: minimum, high: limit });
  return (
    <div className="ui-wb-plot" role="group" aria-label={title ? title + " · " + axis : axis}>
      <div className="ui-wb-caption">
        {title && <strong>{title}</strong>}
        <span>{axis}</span>
      </div>
      <div className="ui-wb-plane">
        <span className="ui-wb-axis" aria-hidden="true" style={{ bottom: zero + "%" }} />
        {data.points.map(({ address, label, value }) => {
          const cell = source.cells.get(address);
          const shown = cell ? c.format(cell, true) : String(value);
          const active = address === selected;
          return (
            <button
              type="button"
              className="ui-wb-mark"
              key={address}
              aria-pressed={active}
              disabled={c.editing || !c.book.cells.has(address)}
              title={label + " · " + shown}
              aria-label={copy.t("point", { label, value: shown, address })}
              onClick={() => c.select(address)}
            >
              <span
                className="ui-wb-column"
                style={{
                  bottom: Math.min(zero, scale(value)) + "%",
                  height: Math.abs(value / span) * 100 + "%",
                }}
              />
              <span
                className="ui-wb-amount"
                data-negative={value < 0}
                style={{ bottom: scale(value) + "%" }}
              >
                {shown}
              </span>
              <span className="ui-wb-category">{label}</span>
            </button>
          );
        })}
      </div>
    </div>
  );
}

function PointSummary({ c, id }: { c: WorkbookController; id: string }) {
  const copy = useCopy(workbookCopy);
  const current = c.book.chart?.points.find((p) => p.address === id);
  const cell = c.book.cells.get(id);
  if (!current || !cell) return null;
  const prior = c.previous?.chart?.points.find((p) => p.address === id);
  const old = c.previous?.cells.get(id);
  const delta = prior && current.value - prior.value;
  const diff =
    delta === undefined
      ? undefined
      : delta === 0
        ? copy.t("unchanged")
        : (delta > 0 ? "+" : "") + c.format({ ...cell, value: delta }, true);
  return (
    <span>
      <strong>
        {current.label} · {id}
      </strong>{" "}
      {prior && old && <>{c.format(old, true)} → </>}
      {c.format(cell, true)} {diff && <>({diff})</>}
    </span>
  );
}

/** An older version shares the current axis unless the reader asks to fit each separately. */
export function WorkbookChart({
  controller: c,
  preview,
}: WorkbookControlProps & { preview?: boolean }): ReactElement | null {
  const copy = useCopy(workbookCopy);
  const [fit, setFit] = useState(false);
  const layout = c.book.layout.chart;
  const chart = c.book.chart;
  const previous = c.previous;
  const before = previous?.chart;
  if (!layout) return null;
  if (!chart || (previous?.layout.chart && !before))
    return (
      <div className="ui-wb-problem" role="status">
        {copy.t("chartError", { range: layout.values })}
      </div>
    );
  const apart = before && (chart.limit !== before.limit || chart.minimum !== before.minimum);
  const common = {
    minimum: Math.min(chart.minimum, before?.minimum ?? 0),
    limit: Math.max(chart.limit, before?.limit ?? 0),
  };
  const shared = !fit || !apart;
  const selected =
    chart.points.find((p) => p.address === c.cell.address)?.address ??
    (before && chart.points.find((p, i) => before.points[i]?.value !== p.value)?.address);
  return (
    <div className="ui-wb-chart" role="group" aria-label={chart.title}>
      <div className="ui-wb-heading">
        <strong>{chart.title}</strong>
        {before && (
          <div className="ui-wb-scale">
            <button
              type="button"
              className="ui-wb-command"
              aria-pressed={!fit}
              onClick={() => setFit(false)}
            >
              {copy.t("shared")}
            </button>
            <button
              type="button"
              className="ui-wb-command"
              aria-pressed={fit}
              onClick={() => setFit(true)}
            >
              {copy.t("fit")}
            </button>
          </div>
        )}
      </div>
      <div className="ui-wb-plots" data-highlight={!!selected}>
        {previous && before && (
          <Plot
            controller={c}
            title={copy.t("before")}
            source={previous}
            data={before}
            bounds={shared ? common : before}
            selected={selected}
          />
        )}
        <Plot
          controller={c}
          title={before ? copy.t(preview ? "preview" : "after") : ""}
          source={c.book}
          data={chart}
          bounds={shared ? common : chart}
          selected={selected}
        />
      </div>
      {apart && shared && before && (
        <p className="ui-wb-auto-scale">
          {copy.t("autoScale", {
            before: before.minimum + "–" + before.limit,
            after: chart.minimum + "–" + chart.limit,
          })}
        </p>
      )}
      {!shared && (
        <p role="status" className="ui-wb-scale-warning">
          {copy.t("scales")}
        </p>
      )}
      <div className="ui-wb-source" aria-live="polite">
        {selected && <PointSummary c={c} id={selected} />}
        <button
          type="button"
          className="ui-wb-command"
          disabled={c.editing}
          onClick={() => c.select(layout.values, true)}
        >
          {copy.t("source", { range: layout.values })}
        </button>
      </div>
    </div>
  );
}
