import { jsonEqual } from "@keel-kit/base";
import type { Label } from "@keel-kit/copy";
import {
  type ChangeGroup,
  type ChangeSet,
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
import type { IconOf, MenuCommand, PrimitiveComponents, UiRegistry } from "@keel-kit/ui-contracts";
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

interface CommentCardProps<R extends UiRegistry> {
  comment: ReportPanelProps["state"]["comments"][number];
  actions: readonly MenuCommand<IconOf<R>>[];
  children: ReactNode;
}

interface DecisionProps extends ReportPanelProps {
  change: ChangeSet;
  group: ChangeGroup;
  onDone: () => void;
}
const text = (s: string) => (s ? { data: s } : word("empty"));
export function changes<R extends UiRegistry>(
  ui: PrimitiveComponents<R, ReactNode>,
  { Editor, ids }: ReportAdapters,
): {
  CommentCard: (props: CommentCardProps<R>) => ReactElement;
  Decision: (props: DecisionProps) => ReactElement;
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
  function CommentCard({ comment, actions, children }: CommentCardProps<R>) {
    return (
      <ui.Menu
        label={word("commentActions")}
        surface="comment"
        items={[
          { id: "copy-comment", icon: "copy", copy: comment.text, label: word("copyComment") },
          ...actions,
        ]}
      >
        <ui.Card title={{ data: comment.text }}>
          {children}
          {!!actions.length && (
            <ui.Inline wrap>
              {actions.map((action) => (
                <ui.Button
                  key={action.id}
                  variant="quiet"
                  label={action.label}
                  disabled={!!action.disabled}
                  onPress={action.run}
                />
              ))}
            </ui.Inline>
          )}
        </ui.Card>
      </ui.Menu>
    );
  }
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
    beforeLabel = word(undo ? "draftNow" : "current"),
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
    const [expanded, expand] = useState(false);
    if (!edits.length) return <Text text={word("same")} />;
    return (
      <ui.Stack gap={2}>
        {edits.map((e, i) => {
          return (
            <ui.Card
              key={JSON.stringify([e.range.id, e.range.from])}
              title={location(before, e.range.id) ?? location(after, e.range.id) ?? word("report")}
            >
              <ui.Grid columns="fit" minColumn={180}>
                <ui.Stack gap={1}>
                  <Text role="footnote" text={beforeLabel} />
                  <Text text={text(contentAt(before, e.range.id)?.text ?? "")} />
                </ui.Stack>
                <ui.Stack gap={1}>
                  <Text role="footnote" text={afterLabel} />
                  <Text role="headline" text={text(contentAt(after, e.range.id)?.text ?? "")} />
                </ui.Stack>
              </ui.Grid>
              {expanded && original && (
                <KeyValue
                  items={
                    undo
                      ? [
                          { key: word("remove"), value: text(e.before) },
                          { key: word("restoreText"), value: text(e.after) },
                        ]
                      : [
                          { key: word("original"), value: text(original[i]?.before ?? e.before) },
                          { key: word("remove"), value: text(e.before) },
                          { key: word("insert"), value: text(e.after) },
                        ]
                  }
                />
              )}
              {e.before === e.after && <Text text={word("format")} />}
            </ui.Card>
          );
        })}
        {original && (
          <ui.Button
            variant="quiet"
            size="sm"
            label={word(expanded ? "hideDetail" : "detail")}
            onPress={() => expand(!expanded)}
          />
        )}
      </ui.Stack>
    );
  };
  function Decision({
    state,
    group,
    change,
    onSource,
    onDone,
    command,
    onView,
    readOnly,
    view,
  }: DecisionProps) {
    const { KeyValue, Text } = ui;
    const [mappings, map] = useState<CommentMapping[]>([]);
    const [target, select] = useState<TextRange>();
    const [previewUndo, showUndo] = useState(false);
    const undo = group.status === "accepted";
    const active = undo || group.status === "pending";
    const result = projectChange(state, group.id, mappings);
    const initial = mappings.length ? projectChange(state, group.id) : result;
    const needs = initial.ok ? initial.value.unresolved : [];
    const prior =
      group.dependsOn?.flatMap((id) => {
        const required = findGroup(state, id);
        return required && required.status !== "accepted" ? [required.title] : [];
      }) ?? [];
    const selected = view.mode === "editing" ? view.selection : undefined;
    const single = group.edits.length === 1 && !group.structure ? group.edits[0] : undefined;
    const insert = single?.before === "";
    const canRetarget =
      selected &&
      containsRange(state.draft, selected) &&
      (insert ? selected.to === selected.from : selected.to > selected.from);
    const decided = group.status === "rejected" || group.status === "undone";
    const activeSuggestion = decided && !!change.manual && !!editingSuggestion(state);
    const reason = !decided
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
    type Action = MenuCommand<IconOf<R>>;
    const actions: Action[] = [];
    const origin = change.origin;
    const source: Action | undefined =
      origin && onSource
        ? {
            id: "change-source",
            icon: "link",
            label: word("changeSource"),
            run: () => {
              onDone();
              onSource(origin, change.base);
            },
          }
        : undefined;
    if (source) actions.push(source);
    function decide(action: "accept" | "reject" | "undo") {
      if (readOnly) return;
      onView({ ...view, focus: "editor" });
      onDone();
      void command(
        action === "reject"
          ? { kind: "reject", groupId: group.id }
          : { kind: action, groupId: group.id, mappings },
      );
    }
    const blockedReason = readOnly
      ? word("readOnly")
      : !result.ok
        ? word("stale")
        : !undo && prior.length
          ? word("requires", { changes: prior.join(" · ") })
          : result.value.unresolved.length
            ? word("commentsFirst")
            : undefined;
    const primary: Action = {
      id: kind,
      label: word(kind),
      icon: undo ? "undo" : "check",
      disabled: !!blockedReason,
      run: () => decide(kind),
    };
    const reject: Action = {
      id: "reject",
      label: word("reject"),
      disabled: readOnly,
      icon: "close",
      run: () => decide("reject"),
    };
    const targetAction: Action = {
      id: "retarget",
      label: word(insert ? "retargetCaret" : "retarget"),
      disabled: readOnly || activeSuggestion || !canRetarget,
      run: () => {
        if (selected && single && canRetarget && !readOnly && !activeSuggestion)
          void command({
            kind: "retarget",
            groupId: group.id,
            edits: [{ ...single, range: selected, before: excerpt(state.draft, selected) }],
          });
      },
    };
    const reopen: Action = {
      id: "reopen",
      label: word("reopen"),
      disabled: !!reason,
      run: () => void command({ kind: "retarget", groupId: group.id, edits: group.edits }),
    };
    if (undo && !previewUndo)
      actions.push({
        id: "preview-undo",
        label: word("previewUndo"),
        icon: "undo",
        run: () => showUndo(true),
      });
    else {
      if (result.ok && active) actions.push(primary);
      if (group.status === "pending") actions.push(reject);
      if (!result.ok && single && !undo) actions.push(targetAction);
      if (decided) actions.push(reopen);
    }
    return (
      <ui.Menu label={word("changeActions")} items={actions} surface="change" layout="block">
        <ui.Stack gap={2}>
          {source && (
            <ui.Button
              variant="quiet"
              size="sm"
              icon="link"
              label={source.label}
              onPress={source.run}
            />
          )}
          {undo && !previewUndo ? (
            <ui.Button
              variant="secondary"
              label={word("previewUndo")}
              onPress={() => showUndo(true)}
            />
          ) : (
            <>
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
                    original={group.edits}
                  />
                  {needs.length > 0 && (
                    <>
                      <ui.Notice placement="inline" message={word("choose")} />
                      <Editor
                        Menu={ui.Menu}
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
                    const commentActions: Action[] = [];
                    if (needs.includes(c.id) && !readOnly) {
                      commentActions.push(
                        {
                          id: "attach",
                          icon: "attach",
                          label: word("attach"),
                          disabled: !target || target.from === target.to,
                          run: () => target && assign(c.id, target),
                        },
                        { id: "detach", label: word("detach"), run: () => assign(c.id, null) },
                      );
                    }
                    return (
                      <CommentCard key={c.id} comment={c} actions={commentActions}>
                        <Text role="label" text={word("old")} />
                        <Range report={state.draft} range={c.range} />
                        <Text role="label" text={word("next")} />
                        <Range report={result.value.report} range={range} />
                      </CommentCard>
                    );
                  })}
                  <ui.Stack gap={1}>
                    {blockedReason && <Text role="footnote" text={blockedReason} />}
                    <ui.Button
                      variant="primary"
                      label={primary.label}
                      disabled={!!primary.disabled}
                      onPress={primary.run}
                    />
                  </ui.Stack>
                </>
              ) : (
                <>
                  {active && <ui.Notice placement="inline" message={word("stale")} />}
                  {group.edits.map((e) => (
                    <KeyValue
                      key={JSON.stringify(e.range)}
                      items={
                        undo
                          ? [
                              {
                                key: word("draftNow"),
                                value: text(contentAt(state.draft, e.range.id)?.text ?? ""),
                              },
                              { key: word("acceptedText"), value: text(e.after) },
                              { key: word("original"), value: text(e.before) },
                            ]
                          : [
                              { key: word("original"), value: text(e.before) },
                              {
                                key: word("current"),
                                value: text(contentAt(state.draft, e.range.id)?.text ?? ""),
                              },
                              { key: word("insert"), value: text(e.after) },
                            ]
                      }
                    />
                  ))}
                  {single && !undo && (
                    <ui.Button
                      label={targetAction.label}
                      disabled={!!targetAction.disabled}
                      onPress={targetAction.run}
                    />
                  )}
                  {reason && <Text role="footnote" text={reason} />}
                  {!decided && insert && !undo && !canRetarget && (
                    <Text role="footnote" text={word("reopenCaret")} />
                  )}
                  {decided && (
                    <ui.Button
                      label={reopen.label}
                      disabled={!!reopen.disabled}
                      onPress={reopen.run}
                    />
                  )}
                </>
              )}
              {group.status === "pending" && (
                <ui.Button
                  variant="secondary"
                  label={reject.label}
                  disabled={readOnly}
                  onPress={reject.run}
                />
              )}
            </>
          )}
        </ui.Stack>
      </ui.Menu>
    );
  }
  return { Decision, Diff, Range, CommentCard };
}
