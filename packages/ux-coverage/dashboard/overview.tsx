import { type JSX, useState } from "react";
import { count } from "../src/count.ts";
import { displayLabel, type Report, type Summary, type Totals } from "../src/index.ts";
import type { Snapshot } from "../src/snapshot.ts";
import { Evidence } from "./detail.tsx";
import { label, ui } from "./registry.ts";

function breakdown(counts: Record<string, number>) {
  return Object.entries(counts)
    .filter(([, n]) => n)
    .map(([name, n]) => n + " " + name)
    .join(" · ");
}

function Metrics({ totals }: { totals: Totals }) {
  const values = [
    ["Tasks", totals.taskResults],
    ["Access", totals.accessCounts],
    ["Observation", totals.observationCounts],
    ["Open by priority", totals.priorities],
  ] as const;
  return (
    <ui.Stack gap={1}>
      <ui.Text text={label(breakdown(totals.counts) || "No active variants")} />
      {values.map(([name, counts]) => {
        const numbers = breakdown(counts);
        return (
          numbers && <ui.Text key={name} role="footnote" text={label(name + " · " + numbers)} />
        );
      })}
    </ui.Stack>
  );
}

function findingCounts(totals: Totals) {
  return count(totals.openFindings, "open finding") + " · " + count(totals.conflicts, "conflict");
}

export function Breakdown({ totals, report }: { totals: Summary; report?: Report }): JSX.Element {
  const [folded, fold] = useState(true);
  const [by, group] = useState("area");
  const groups =
    by === "area"
      ? totals.areas.map((t) => [t.area, t] as const)
      : by === "role"
        ? totals.roles.map((t) => [t.role, t] as const)
        : totals.devices.map((t) => [t.device, t] as const);
  return (
    <ui.Card
      title={label((folded ? "Show" : "Hide") + " breakdown by area, role or device")}
      {...(report && {
        subtitle: label("Tasks · " + (breakdown(totals.taskResults) || "No active variants")),
      })}
      folded={folded}
      foldable
      onToggle={fold}
    >
      <ui.Segmented
        label={label("Group by")}
        options={[
          { value: "area", label: label("Area") },
          { value: "role", label: label("Role") },
          { value: "device", label: label("Device") },
        ]}
        value={by}
        onChange={group}
      />
      <ui.Grid columns="fit" minColumn={238}>
        {groups.map(([id, groupTotals]) => (
          <ui.Card
            key={id ?? ""}
            variant="plain"
            title={label(id === null ? "No area assigned" : report ? displayLabel(report, id) : id)}
            subtitle={label(findingCounts(groupTotals))}
          >
            <Metrics totals={groupTotals} />
          </ui.Card>
        ))}
      </ui.Grid>
      <ui.Text
        role="footnote"
        text={label(
          "Coverage and task totals exclude retired variants. Their open findings remain visible.",
        )}
      />
    </ui.Card>
  );
}

export function peers(data: Snapshot): { id: string; name: string; report: Report }[] {
  return [
    { id: "", name: data.label ?? "Product", report: data },
    ...Object.entries(data.comparisons?.references ?? {}).map(([id, report]) => ({
      id,
      name: report.label ?? id,
      report,
    })),
  ];
}

export function Overview({
  data,
  inspect,
}: {
  data: Snapshot;
  inspect: (id: string) => void;
}): JSX.Element {
  const overall = data.comparisons?.overall ?? data;
  return (
    <>
      <ui.Stack gap={2}>
        <ui.Text role="title2" level={2} text={label("All catalogues")} />
        <ui.Text role="headline" text={label(findingCounts(overall))} />
        <Metrics totals={overall} />
      </ui.Stack>
      <Breakdown totals={overall} />
      <ui.Text role="title3" level={2} text={label("By catalogue")} />
      <ui.Grid columns="fit" minColumn={270}>
        {peers(data).map(({ id, name, report }) => (
          <ui.Card
            key={id}
            title={label(name)}
            subtitle={label(count(report.rows.length, "variant") + " · " + findingCounts(report))}
          >
            <Metrics totals={report} />
            <ui.Button
              variant="tinted"
              size="sm"
              label={label("View variants")}
              onPress={() => inspect(id)}
            />
          </ui.Card>
        ))}
      </ui.Grid>
    </>
  );
}

export function EvidenceIndex({ artifacts }: Pick<Snapshot, "artifacts">): JSX.Element | null {
  const [folded, fold] = useState(true);
  const files = Object.entries(artifacts ?? {});
  if (!files.length) return null;
  return (
    <ui.Card
      foldable
      folded={folded}
      onToggle={fold}
      title={label((folded ? "Show" : "Hide") + " local evidence · " + files.length)}
      subtitle={label(
        breakdown(
          Object.fromEntries(
            Object.entries(Object.groupBy(files, ([, item]) => item.status)).map(([k, v]) => [
              k,
              v?.length ?? 0,
            ]),
          ),
        ),
      )}
    >
      <ui.Grid columns="fit" minColumn={220}>
        {files.map(([path]) => (
          <Evidence key={path} value={path} />
        ))}
      </ui.Grid>
    </ui.Card>
  );
}
