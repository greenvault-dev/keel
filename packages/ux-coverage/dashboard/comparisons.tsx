import { type JSX, useState } from "react";
import { count } from "../src/count.ts";
import type {
  Assessment,
  ComparisonEntry,
  ComparisonReport,
  ComparisonRow,
  CoverageRow,
  Observation,
} from "../src/index.ts";
import { Detail, Evidence, findingTitle } from "./detail.tsx";
import { Filter } from "./filter.tsx";
import { label, ui } from "./registry.ts";

interface ComparisonsProps {
  product: CoverageRow[];
  report: ComparisonReport;
  query: URLSearchParams;
  compact: boolean;
  change: (key: string, value: string) => void;
}

interface Paths {
  product: CoverageRow[];
  reference: CoverageRow[];
}

const source = {
  direct: "Direct",
  documentation: "Indirect · Documentation",
  recollection: "Indirect · Recollection",
  blocked: "Blocked",
} satisfies Record<Observation["source"], string>;

function PathCard({ name, row, notes }: { name: string; row: CoverageRow; notes: Observation[] }) {
  const { variant } = row;
  const [open, setOpen] = useState(false);
  const [, anchor] = ui.useAnchor();
  const title = label("Path details · " + name + " · " + variant.id);
  return (
    <ui.Card
      variant="plain"
      title={label(name)}
      subtitle={label([variant.role, variant.device, variant.screens.join(" → ")].join(" · "))}
    >
      {notes.map((note, i) => {
        const action = row.history.find((entry) => entry.id === note.review)?.action;
        const review = action?.kind === "review" ? action : undefined;
        return (
          <ui.Stack key={i} gap={2}>
            <ui.Text role="headline" text={label(source[note.source] + " · " + note.observedOn)} />
            {review && (
              <>
                <ui.Text
                  role="callout"
                  text={label(
                    "Build " + review.build + " · " + review.runtime + " · " + review.outcome,
                  )}
                />
                <ui.Text text={label(review.summary)} />
              </>
            )}
            <ui.Text role="footnote" text={label(note.context)} />
            {[...new Set([...(review?.evidence ?? []), ...(note.evidence ?? [])])].map((value) => (
              <Evidence key={value} value={value} />
            ))}
            {note.review && <ui.Text role="mono" text={label("Review · " + note.review)} />}
          </ui.Stack>
        );
      })}
      {!notes.length && <ui.Text text={label("No comparison evidence yet.")} />}
      <ui.Inline wrap>
        <ui.Text role="footnote" text={label("Current coverage")} />
        <ui.StatusMark state={{ domain: "coverage", value: row.state }} showWord />
        <ui.Button
          anchor={anchor}
          size="sm"
          variant="tinted"
          label={title}
          onPress={() => setOpen(true)}
        />
      </ui.Inline>
      <ui.Sheet
        kind="modal"
        source={anchor}
        title={title}
        open={open}
        initialFocus="content"
        onDismiss={() => setOpen(false)}
      >
        {open && <Detail row={row} />}
      </ui.Sheet>
    </ui.Card>
  );
}

function Pair({
  paths,
  name,
  assessment,
}: {
  paths: Paths;
  name: string;
  assessment?: Assessment;
}) {
  return (
    <ui.Grid columns="fit" minColumn={270}>
      {(["product", "reference"] as const).map((side) => (
        <ui.Stack key={side} gap={3}>
          {paths[side].map((row) => (
            <PathCard
              key={row.variant.id}
              row={row}
              name={side === "product" ? "Our product" : name}
              notes={assessment?.[side].filter((note) => note.variant === row.variant.id) ?? []}
            />
          ))}
        </ui.Stack>
      ))}
    </ui.Grid>
  );
}

function RecordInfo({ entry }: { entry: ComparisonEntry }) {
  const { id, action, at } = entry;
  return (
    <>
      <ui.Text role="footnote" text={label([action.reviewer, at, id].join(" · "))} />
      {action.replaces && (
        <ui.Text role="footnote" text={label("Replaces · " + action.replaces.join(", "))} />
      )}
    </>
  );
}

function Comparison({ row, paths }: { row: ComparisonRow; paths: Paths }) {
  const { mapping, dimension, state, history, reasons } = row;
  const [folded, setFolded] = useState(true);
  const current = new Set([...row.assessments, ...row.decisions]);
  const previous = history.filter((entry) => !current.has(entry.id));
  const inactive = row.needsRevisit || state === "retired" || state === "overridden";
  const findings = paths.product.flatMap((path) => path.findings);
  function record(entry: ComparisonEntry) {
    const { action } = entry;
    const prior = inactive || !current.has(entry.id);
    return (
      <ui.Stack key={entry.id} gap={2}>
        {action.kind === "assess" ? (
          <>
            <ui.Text role="headline" text={label(action.summary)} />
            <Pair paths={paths} name={mapping.reference} assessment={action} />
            <ui.Grid columns="fit" minColumn={270}>
              <ui.Stack gap={2}>
                <ui.Text
                  role="headline"
                  text={label(
                    (prior ? "Previous assessment" : "Assessment") + " · " + action.verdict,
                  )}
                />
                <ui.Text
                  role="callout"
                  text={label("Equivalence · " + action.equivalence + " · " + action.limits)}
                />
                {action.recheck && (
                  <ui.Text text={label("Recheck of decision · " + action.recheck)} />
                )}
                <RecordInfo entry={entry} />
              </ui.Stack>
              {history
                .filter(
                  ({ id, action: a }) =>
                    row.decisions.includes(id) && a.kind === "decide" && a.assessment === entry.id,
                )
                .map(record)}
            </ui.Grid>
          </>
        ) : (
          <>
            <ui.Text
              role="headline"
              text={label((prior ? "Previous decision" : "Decision") + " · " + action.choice)}
            />
            <ui.Text text={label(action.summary)} />
            <ui.Text role="footnote" text={label("For assessment · " + action.assessment)} />
            {action.findings?.map((id) => {
              const finding = findings.find((item) => item.id === id);
              return (
                finding && (
                  <ui.Text
                    key={id}
                    text={label(findingTitle(finding) + " · " + finding.summary + " · " + id)}
                  />
                )
              );
            })}
            {action.issue && <Evidence value={action.issue} />}
            <RecordInfo entry={entry} />
          </>
        )}
      </ui.Stack>
    );
  }
  return (
    <ui.Stack gap={3}>
      <ui.Divider />
      <ui.Inline wrap>
        <ui.StatusMark state={{ domain: "comparison", value: state }} showWord />
        <ui.Text
          role="label"
          text={label([mapping.area, mapping.level, mapping.id, mapping.reference].join(" · "))}
        />
      </ui.Inline>
      <ui.Text role="title3" level={2} text={label(mapping.goal + " · " + dimension)} />
      {!!reasons.length && (
        <ui.Card variant="attention">
          {reasons.map((reason, i) => (
            <ui.Text key={i} role="callout" text={label(reason)} />
          ))}
        </ui.Card>
      )}
      {!row.assessments.length && <Pair paths={paths} name={mapping.reference} />}
      {history.filter((entry) => row.assessments.includes(entry.id)).map(record)}
      {!!previous.length && (
        <ui.Card
          foldable
          folded={folded}
          onToggle={setFolded}
          title={label((folded ? "Show" : "Hide") + " comparison history · " + previous.length)}
        >
          {previous.toReversed().map(record)}
        </ui.Card>
      )}
    </ui.Stack>
  );
}

export function Comparisons({
  product,
  report,
  query,
  change,
  compact,
}: ComparisonsProps): JSX.Element {
  const { rows, coverage, references } = report;
  const goals = new Map(product.map((path) => [path.variant.id, path.goal]));
  const fields = [
    ["goal", "Goal", [...goals.values(), ...rows.map(({ mapping }) => mapping.goal)]],
    ["area", "Area", rows.map(({ mapping }) => mapping.area)],
    ["reference", "Reference", Object.keys(references)],
    ["dimension", "Dimension", rows.map((row) => row.dimension)],
    ["state", "State", rows.map((row) => row.state)],
  ] as const;
  const goal = query.get("goal");
  const inGoal = rows.filter(
    ({ mapping }) =>
      !goal || mapping.goal === goal || mapping.variants.some((id) => goals.get(id) === goal),
  );
  const matches = (key: string, value: string) => !query.get(key) || query.get(key) === value;
  const visible = inGoal.filter(
    ({ mapping, dimension, state }) =>
      matches("area", mapping.area) &&
      matches("reference", mapping.reference) &&
      matches("dimension", dimension) &&
      matches("state", state),
  );
  const filters = fields.map(([key, name, options]) => (
    <Filter
      key={key}
      name={name}
      values={options}
      value={query.get(key) ?? ""}
      onChange={(v) => change(key, v)}
    />
  ));
  const summary = "Showing " + visible.length + " of " + count(rows.length, "comparison");
  function reset() {
    const next = new URLSearchParams(query);
    for (const [key] of fields) next.delete(key);
    location.hash = next.toString();
  }
  return (
    <>
      <ui.Stack gap={2}>
        <ui.Text role="headline" text={label("Verified reference paths · All active mappings")} />
        <ui.Inline wrap>
          {Object.entries(coverage).map(([name, { verified, total, percent }]) => (
            <ui.Text
              key={name}
              text={label(
                name +
                  " · " +
                  (percent === null
                    ? "No active paths"
                    : verified + "/" + total + " (" + percent + "%)"),
              )}
            />
          ))}
        </ui.Inline>
      </ui.Stack>
      {compact && filters[0]}
      <ui.Grid columns="fit" minColumn={compact ? 135 : 212}>
        {compact ? filters.slice(1) : filters}
      </ui.Grid>
      <ui.Inline wrap>
        <ui.LiveRegion text={label(summary)} />
        {fields.some(([key]) => query.has(key)) && (
          <ui.Button variant="quiet" label={label("Reset filters")} onPress={reset} />
        )}
      </ui.Inline>
      {visible.map((row) => {
        const { mapping } = row;
        const paths = {
          product: product.filter((path) => mapping.variants.includes(path.variant.id)),
          reference:
            references[mapping.reference]?.rows.filter((path) =>
              mapping.paths.includes(path.variant.id),
            ) ?? [],
        };
        return <Comparison key={mapping.id + "/" + row.dimension} row={row} paths={paths} />;
      })}
      {!visible.length && (
        <ui.EmptyState
          kind="empty"
          title={label(
            inGoal.length ? "No matching comparisons" : "No reference selected for this goal",
          )}
          body={label(
            inGoal.length
              ? "Try another filter or reset this view."
              : "The goal remains in product coverage.",
          )}
        />
      )}
    </>
  );
}
