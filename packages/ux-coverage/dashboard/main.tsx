/// <reference types="vite/client" />
// oxlint-disable-next-line import/no-unassigned-import -- renderer styles
import "@keel-kit/ui-web/styles.css";
import { CopyProvider } from "@keel-kit/copy/react";
import { widthFormSource } from "@keel-kit/device/web";
import { themeSet } from "@keel-kit/theme";
import { paper } from "@keel-kit/theme/fixtures";
import { type Form, uiCopy } from "@keel-kit/ui-contracts";
import { memoryPreferenceStore } from "@keel-kit/ui-contracts/testing/preference-store";
import { useState, useSyncExternalStore } from "react";
import { createRoot } from "react-dom/client";
import { count } from "../src/count.ts";
import { type CoverageRow, displayLabel, type Report, reportFor } from "../src/index.ts";
import type { Snapshot } from "../src/snapshot.ts";
import { Comparisons } from "./comparisons.tsx";
import { Detail } from "./detail.tsx";
import { Filter } from "./filter.tsx";
import { load } from "./load.ts";
import { Breakdown, EvidenceIndex, Overview, peers } from "./overview.tsx";
import { coverage, label, statusOrder, ui } from "./registry.ts";

const form = widthFormSource();
const preferences = memoryPreferenceStore();
const themes = themeSet(paper);
const ShellFrame = ui.ShellFrame.bind(ui);
const title = label("UX coverage");
const facets = [
  ["area", "Area"],
  ["journey", "Journey"],
  ["screen", "Screen"],
  ["role", "Role"],
  ["device", "Device"],
  ["build", "Build in history"],
  ["taskResult", "Task result"],
  ["access", "Access"],
  ["observation", "Observation"],
  ["priority", "Open finding priority"],
] as const;
type Facet = (typeof facets)[number][0];
function facetLabel(report: Report, key: Facet, id: string) {
  switch (key) {
    case "area":
    case "screen":
    case "role":
    case "device":
    case "journey":
      return displayLabel(report, id);
    default:
      return id;
  }
}
function values(row: CoverageRow, key: Facet) {
  switch (key) {
    case "area":
      return row.area === null ? [] : [row.area];
    case "priority":
      return row.findings.filter((f) => f.open).map((f) => f.priority);
    case "taskResult":
    case "access":
    case "observation":
      return [row[key]];
    case "screen":
      return row.variant.screens;
    case "build":
      return row.builds;
    default:
      return [row.variant[key]];
  }
}

function reset(query: URLSearchParams) {
  const clean = new URLSearchParams();
  clean.set("view", "product");
  const peer = query.get("peer");
  if (peer) clean.set("peer", peer);
  return clean;
}

function Filters({ report, query }: { report: Report; query: URLSearchParams }) {
  const [, source] = ui.useAnchor();
  const [draft, setDraft] = useState<URLSearchParams>();
  function set(key: Facet, value: string) {
    const next = new URLSearchParams(draft);
    if (value) next.set(key, value);
    else next.delete(key);
    setDraft(next);
  }
  function close() {
    setDraft(undefined);
  }
  return (
    <>
      <ui.Button
        variant="tinted"
        anchor={source}
        label={label("Filters")}
        icon="filters"
        onPress={() => setDraft(new URLSearchParams(query))}
      />
      <ui.Sheet
        kind="modal"
        source={source}
        title={label("Filter variants")}
        initialFocus="first"
        open={!!draft}
        onDismiss={close}
      >
        <ui.Stack gap={4}>
          <ui.Grid columns="fit" minColumn={135}>
            {facets.map(([key, name]) => (
              <Filter
                key={key}
                name={name}
                value={draft?.get(key) ?? ""}
                values={report.rows.flatMap((row) => values(row, key))}
                display={(v) => facetLabel(report, key, v)}
                onChange={(v) => set(key, v)}
              />
            ))}
          </ui.Grid>
          <ui.Text
            role="footnote"
            text={label("Build matches the review history. Status always shows current coverage.")}
          />
          <ui.Inline wrap>
            <ui.Button
              label={label("Show variants")}
              onPress={() => {
                if (draft) apply(draft);
                close();
              }}
            />
            <ui.Button
              variant="quiet"
              label={label("Reset filters")}
              onPress={() => setDraft(reset(query))}
            />
            <ui.Button variant="quiet" label={label("Cancel")} onPress={close} />
          </ui.Inline>
        </ui.Stack>
      </ui.Sheet>
    </>
  );
}

function VariantButton({
  report,
  row,
  current,
  select,
}: {
  report: Report;
  row: CoverageRow;
  current: boolean;
  select: () => void;
}) {
  const { variant: v, state, openFindings, conflicts } = row;
  const meta = [
    displayLabel(report, v.role),
    displayLabel(report, v.device),
    row.taskResult !== "unknown" && "Task " + row.taskResult,
    v.retired && "Retired",
    openFindings > 0 && count(openFindings, "open finding"),
    conflicts > 0 && count(conflicts, "conflict"),
  ];
  return (
    <ui.Row
      kind="entry"
      current={current}
      onOpen={select}
      title={label(
        [
          Object.hasOwn(report.labels, v.id) && displayLabel(report, v.id),
          displayLabel(report, v.journey),
          v.screens.map((id) => displayLabel(report, id)).join(" → "),
        ]
          .filter(Boolean)
          .join(" · "),
      )}
      facts={[{ type: "text", text: label(meta.filter(Boolean).join(" · ")) }]}
      lead={{ type: "status", state: { domain: "coverage", value: state } }}
      trail={{ type: "chevron" }}
    />
  );
}

function subscribe(notify: () => void) {
  window.addEventListener("hashchange", notify);
  return () => window.removeEventListener("hashchange", notify);
}

function apply(next: URLSearchParams) {
  next.delete("variant");
  location.hash = next.toString();
}

function change(key: string, value: string) {
  const next = new URLSearchParams(location.hash.slice(1));
  if (value) next.set(key, value);
  else next.delete(key);
  if (key === "variant") location.hash = next.toString();
  else apply(next);
}
function back() {
  change("variant", "");
}

function inspect(peer: string) {
  const query = new URLSearchParams({ view: "product" });
  if (peer) query.set("peer", peer);
  apply(query);
}

function Dashboard({ data, size }: { data: Snapshot; size: Form }) {
  const { comparisons } = data;
  const hash = useSyncExternalStore(subscribe, () => location.hash);
  const query = new URLSearchParams(hash.slice(1));
  const catalogues = peers(data);
  const peer = catalogues.find((p) => p.id === query.get("peer"));
  const report = peer?.report ?? data;
  const { rows } = report;
  const view = comparisons
    ? (query.get("view") ?? (query.size ? "product" : "overview"))
    : "product";
  const compare = view === "comparisons" && comparisons;
  const status = query.get("status");
  const open = query.has("open");
  const conflicts = query.has("conflicts");
  const variant = query.get("variant");
  const scoped = reportFor(
    rows.filter((row) =>
      facets.every(([key]) => {
        const pick = query.get(key);
        return !pick || values(row, key).includes(pick);
      }),
    ),
    report,
  );
  const base = reportFor(
    scoped.rows.filter((row) => (!open || row.openFindings) && (!conflicts || row.conflicts)),
    report,
  );
  const visible = base.rows.filter(
    (row) => !status || (!row.variant.retired && row.state === status),
  );
  const selected = visible.find((row) => row.variant.id === variant);
  const phone = size === "phone";
  const current = view !== "product" ? undefined : (selected ?? (phone ? undefined : visible[0]));
  const retired = base.rows.filter((row) => row.variant.retired).length;
  const picks = [
    ...facets.map(([key, name]) =>
      query.has(key) ? name + " · " + facetLabel(report, key, query.get(key) ?? "") : null,
    ),
    status && "Current status · " + status,
    open && "Open findings",
    conflicts && "Conflicts",
  ].filter(Boolean);

  const details = current && (
    <Detail key={(peer?.id ?? "") + "/" + current.variant.id} row={current} report={report} />
  );
  const matches =
    count(visible.length, "variant") +
    " · " +
    count(new Set(visible.map((row) => row.variant.journey)).size, "journey");
  return (
    <ShellFrame
      form={size}
      dockMode={current && !phone ? "panel" : "hidden"}
      dockTitle={label("Variant details")}
      dockWidth={440}
      keyboardInset={0}
      onDismiss={back}
      dock={phone ? null : details}
    >
      <ui.Page title={title}>
        <ui.Inset space={phone ? 3 : 6}>
          <ui.Stack gap={4}>
            <ui.Inline wrap>
              <ui.Icon icon="notebook" />
              <ui.Text role={phone ? "title1" : "display"} level={1} text={title} />
              <ui.Text role="footnote" text={label("keel-ux " + data.toolVersion)} />
              {comparisons && (
                <ui.Segmented
                  label={label("View")}
                  options={[
                    { value: "overview", label: label("Peers") },
                    { value: "product", label: label("Variants") },
                    { value: "comparisons", label: label("Comparisons") },
                  ]}
                  value={view}
                  onChange={(next) => apply(new URLSearchParams({ view: next }))}
                />
              )}
            </ui.Inline>
            {(view === "overview" || !comparisons) && <EvidenceIndex {...data} />}
            {view === "overview" ? (
              <Overview data={data} inspect={inspect} />
            ) : compare ? (
              <Comparisons
                compact={phone}
                product={data}
                report={compare}
                query={query}
                change={change}
              />
            ) : (
              <>
                {comparisons && (
                  <ui.Field
                    kind="select"
                    label={label("Catalogue")}
                    options={catalogues.map(({ id, name }) => ({ value: id, label: label(name) }))}
                    value={peer?.id ?? ""}
                    onChange={inspect}
                  />
                )}
                <ui.LiveRegion text={label(matches)} />
                <ui.Grid columns="fit" minColumn={135} gap={2}>
                  {statusOrder.map((state) => (
                    <ui.Chip
                      kind="filter"
                      key={state}
                      pressed={status === state}
                      icon={coverage[state].glyph}
                      label={coverage[state].word}
                      count={base.counts[state]}
                      onToggle={(v) => change("status", v ? state : "")}
                    />
                  ))}
                </ui.Grid>
                {retired > 0 && (
                  <ui.Text
                    role="footnote"
                    text={label("Current status totals exclude " + retired + " retired.")}
                  />
                )}
                <ui.Inline wrap>
                  <Filters report={report} query={query} />
                  <ui.Chip
                    kind="filter"
                    {...(!phone && { icon: "finding" })}
                    label={label("Open findings")}
                    count={scoped.openFindings}
                    pressed={open}
                    onToggle={(v) => change("open", v ? "1" : "")}
                  />
                  <ui.Chip
                    kind="filter"
                    {...(!phone && { icon: "conflict" })}
                    label={label("Conflicts")}
                    count={scoped.conflicts}
                    pressed={conflicts}
                    onToggle={(v) => change("conflicts", v ? "1" : "")}
                  />
                </ui.Inline>
                {picks.length > 0 && (
                  <ui.Inline wrap>
                    <ui.Button
                      variant="quiet"
                      label={label("Reset")}
                      onPress={() => apply(reset(query))}
                    />
                    <ui.Text
                      role="footnote"
                      text={label(
                        picks.join(" / ") + (query.has("build") ? ". Showing current status." : ""),
                      )}
                    />
                  </ui.Inline>
                )}
                {!!visible.length && (
                  <Breakdown totals={reportFor(visible, report)} report={report} />
                )}
                {visible.length ? (
                  <ui.List label={label("Variants")}>
                    {visible.map((row) => (
                      <VariantButton
                        key={row.variant.id}
                        report={report}
                        row={row}
                        current={row === current}
                        select={() => change("variant", row.variant.id)}
                      />
                    ))}
                  </ui.List>
                ) : (
                  <ui.EmptyState
                    kind="empty"
                    title={label("No matching variants")}
                    body={label("Try another filter or reset this view.")}
                  />
                )}
              </>
            )}
          </ui.Stack>
        </ui.Inset>
      </ui.Page>
      <ui.Sheet
        kind="modal"
        title={label("Variant details")}
        initialFocus="first"
        open={phone && !!current}
        onDismiss={back}
      >
        <ui.Button variant="quiet" icon="arrow-left" label={label("All variants")} onPress={back} />
        {phone && details}
      </ui.Sheet>
    </ShellFrame>
  );
}

function App({ data }: { data: Awaited<ReturnType<typeof load>> }) {
  const size = useSyncExternalStore(
    (fn) => form.subscribe(fn),
    () => form.get(),
  );
  return (
    <CopyProvider namespaces={[uiCopy]} defaultLocale="en">
      <ui.UiProvider themes={themes} preferences={preferences} form={size} viewportFrame>
        {"message" in data ? (
          <ui.Page title={title}>
            <ui.EmptyState
              title={label("Couldn’t load coverage")}
              body={label(data.message)}
              action={{ label: label("Retry"), onPress: () => location.reload() }}
            />
          </ui.Page>
        ) : (
          <Dashboard data={data} size={size} />
        )}
      </ui.UiProvider>
    </CopyProvider>
  );
}
export async function mount(): Promise<void> {
  const root = document.getElementById("root");
  if (root) createRoot(root).render(<App data={await load()} />);
}
