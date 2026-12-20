import { jsonEqual } from "@keel-kit/base";
import type { Label } from "@keel-kit/copy";
import {
  type ChangeGroup,
  type CommentMapping,
  compareReports,
  containsRange,
  contentAt,
  editingSuggestion,
  findGroup,
  projectChange,
  type Replacement,
  type Report,
  replace,
  type TextRange,
} from "@keel-kit/documents";
import type { PrimitiveComponents, UiRegistry } from "@keel-kit/ui-contracts";
import { type ReactElement, type ReactNode, useState } from "react";
import { word } from "./copy.ts";
import type { ReportAdapters, ReportPanelProps } from "./index.ts";
import { excerpt } from "./projection.ts";

function location(report: Report, id: string) {
  const count = { paragraph: 0, heading: 0, table: 0 };
  for (const block of report.blocks) {
    const n = ++count[block.kind];
    if (block.kind !== "table") {
      if (block.id === id) return word(block.kind, { n });
      continue;
    }
    for (const [i, row] of block.rows.entries()) {
      const column = row.cells.findIndex((cell) => cell.id === id);
      if (column >= 0) return word("cell", { n, row: i + 1, column: column + 1 });
    }
  }
  return undefined;
}

const text = (s: string) => (s ? { data: s } : word("empty"));
export function changes<R extends UiRegistry>(
  ui: PrimitiveComponents<R, ReactNode>,
  { Editor, ids }: ReportAdapters,
): {
  Decision: (props: ReportPanelProps & { group: ChangeGroup }) => ReactElement;
  Diff: (props: {
    before: Report;
    after: Report;
    edits?: Replacement[];
    original?: Replacement[];
    undo?: boolean;
    beforeLabel?: Label;
    afterLabel?: Label;
  }) => ReactElement;
  Range: (props: { report: Report; range: TextRange | null }) => ReactElement;
} {
  const Range = ({ report, range }: { report: Report; range: TextRange | null }) => {
    const { Text } = ui;
    return (
      <Text
        role="footnote"
        text={
          range
            ? word("range", {
                text: excerpt(report, range),
              })
            : word("unattached")
        }
      />
    );
  };
  const Diff = ({
    before,
    after,
    edits = compareReports(before, after),
    original,
    undo = false,
    beforeLabel = word("current"),
    afterLabel = word(undo ? "afterUndo" : "final"),
  }: {
    before: Report;
    after: Report;
    edits?: Replacement[];
    original?: Replacement[];
    undo?: boolean;
    beforeLabel?: Label;
    afterLabel?: Label;
  }) => {
    const { KeyValue, Text } = ui;
    if (!edits.length) return <Text text={word("same")} />;
    return (
      <ui.Stack gap={2}>
        {edits.map((e, i) => {
          return (
            <ui.Card
              key={JSON.stringify([e.range.id, e.range.from])}
              title={location(before, e.range.id) ?? location(after, e.range.id) ?? word("report")}
            >
              <KeyValue
                items={[
                  ...(original
                    ? [{ key: word("original"), value: text(original[i]?.before ?? e.before) }]
                    : []),
                  { key: beforeLabel, value: text(contentAt(before, e.range.id)?.text ?? "") },
                  ...(original
                    ? [
                        { key: word("remove"), value: text(e.before) },
                        { key: word("insert"), value: text(e.after) },
                      ]
                    : []),
                  {
                    key: afterLabel,
                    value: text(contentAt(after, e.range.id)?.text ?? ""),
                  },
                ]}
              />
              {e.before === e.after && <Text text={word("format")} />}
            </ui.Card>
          );
        })}
      </ui.Stack>
    );
  };
  function Decision({
    state,
    group,
    command,
    onView,
    readOnly,
    view,
  }: ReportPanelProps & { group: ChangeGroup }) {
    const { KeyValue, Text } = ui;
    const [mappings, map] = useState<CommentMapping[]>([]);
    const [target, select] = useState<TextRange>();
    const [previewUndo, showUndo] = useState(false);
    const undo = group.status === "accepted";
    if (undo && !previewUndo)
      return (
        <ui.Button variant="secondary" label={word("previewUndo")} onPress={() => showUndo(true)} />
      );
    const active = undo || group.status === "pending";
    const result = projectChange(state, group.id, mappings);
    const initial = mappings.length ? projectChange(state, group.id) : result;
    const needs = initial.ok ? initial.value.unresolved : [];
    const prior =
      group.dependsOn
        ?.map((id) => findGroup(state, id))
        .filter((g) => g && g.status !== "accepted") ?? [];
    const selected = view.mode === "editing" ? view.selection : undefined;
    const single = group.edits.length === 1 && !group.structure ? group.edits[0] : undefined;
    const insert = single?.before === "";
    const canRetarget =
      selected &&
      containsRange(state.draft, selected) &&
      (insert ? selected.to === selected.from : selected.to > selected.from);
    const reopen = group.status === "rejected" || group.status === "undone";
    const activeSuggestion =
      reopen &&
      !!editingSuggestion(state) &&
      state.changes.some((change) => change.manual && change.groups.includes(group));
    const reason = !reopen
      ? undefined
      : readOnly
        ? word("readOnly")
        : activeSuggestion
          ? word("reopenActive")
          : group.structure
            ? word("reopenStructure")
            : insert
              ? word("reopenCaret")
              : !replace(state.draft, group.edits)
                ? word("reopenMismatch")
                : undefined;
    const kind = undo ? "undo" : "accept";
    function assign(id: string, range: TextRange | null) {
      map([...mappings.filter((m) => m.id !== id), { id, range }]);
    }
    return (
      <ui.Stack gap={2}>
        {undo && (
          <ui.Notice
            placement="inline"
            message={word("undoHint")}
            action={{ label: word("close"), onPress: () => showUndo(false) }}
          />
        )}
        {result.ok ? (
          <>
            <Diff
              undo={undo}
              before={state.draft}
              after={result.value.report}
              edits={result.value.edits}
              original={undo ? result.value.edits : group.edits}
            />
            {needs.length > 0 && (
              <>
                <ui.Notice placement="inline" message={word("choose")} />
                <Editor
                  label={word(undo ? "afterUndo" : "final")}
                  value={result.value.report}
                  readOnly
                  anchors={[]}
                  nextId={() => ids.next()}
                  onChange={() => {}}
                  onConflict={() => {}}
                  onSelection={select}
                />
              </>
            )}
            {state.comments.map((c) => {
              const range = result.value.comments.find((n) => n.id === c.id)?.range ?? null;
              if (
                !needs.includes(c.id) &&
                jsonEqual(range, c.range) &&
                (!c.range ||
                  !range ||
                  excerpt(state.draft, c.range) === excerpt(result.value.report, range))
              )
                return null;
              return (
                <ui.Card key={c.id} title={{ data: c.text }}>
                  <Text role="label" text={word("old")} />
                  <Range report={state.draft} range={c.range} />
                  <Text role="label" text={word("next")} />
                  <Range report={result.value.report} range={range} />
                  {needs.includes(c.id) && (
                    <ui.Inline wrap>
                      <ui.Button
                        disabled={!target || target.from === target.to}
                        label={word("attach")}
                        onPress={() => target && assign(c.id, target)}
                      />
                      <ui.Button label={word("detach")} onPress={() => assign(c.id, null)} />
                    </ui.Inline>
                  )}
                </ui.Card>
              );
            })}
            {!undo && prior.length > 0 && (
              <ui.Section label={word("requires")}>
                {prior.map((g) => g && <Text key={g.id} text={{ data: g.title }} />)}
              </ui.Section>
            )}
            <ui.Button
              variant="primary"
              label={word(kind)}
              disabled={
                readOnly || (!undo && prior.length > 0) || result.value.unresolved.length > 0
              }
              onPress={() => {
                onView({ ...view, focus: "editor" });
                void command({ kind, groupId: group.id, mappings });
              }}
            />
          </>
        ) : (
          <>
            {active && <ui.Notice placement="inline" message={word("stale")} />}
            {group.edits.map((e) => (
              <KeyValue
                key={JSON.stringify(e.range)}
                items={[
                  { key: word("original"), value: { data: e.before } },
                  {
                    key: word("current"),
                    value: { data: contentAt(state.draft, e.range.id)?.text ?? "" },
                  },
                  { key: word("insert"), value: { data: e.after } },
                ]}
              />
            ))}
            {single && !undo && (
              <ui.Button
                label={word(insert ? "retargetCaret" : "retarget")}
                disabled={readOnly || activeSuggestion || !canRetarget}
                onPress={() =>
                  selected &&
                  void command({
                    kind: "retarget",
                    groupId: group.id,
                    edits: [{ ...single, range: selected, before: excerpt(state.draft, selected) }],
                  })
                }
              />
            )}
            {reason && <ui.Text role="footnote" text={reason} />}
            {!reopen && insert && !undo && !canRetarget && (
              <ui.Text role="footnote" text={word("reopenCaret")} />
            )}
            {reopen && (
              <ui.Button
                label={word("reopen")}
                disabled={!!reason}
                onPress={() =>
                  void command({ kind: "retarget", groupId: group.id, edits: group.edits })
                }
              />
            )}
          </>
        )}
        {group.status === "pending" && (
          <ui.Button
            variant="secondary"
            label={word("reject")}
            disabled={readOnly}
            onPress={() => {
              onView({ ...view, focus: "editor" });
              void command({ kind: "reject", groupId: group.id });
            }}
          />
        )}
      </ui.Stack>
    );
  }
  return { Decision, Diff, Range };
}
