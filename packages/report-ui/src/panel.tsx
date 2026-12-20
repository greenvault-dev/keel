import { jsonEqual } from "@keel-kit/base";
import type { Label } from "@keel-kit/copy";
import { useLabel } from "@keel-kit/copy/react";
import {
  changeGroups,
  claimValues,
  compareReports,
  conflicts,
  containsRange,
  documentStatus,
  draftRevision,
  editingSuggestion,
  findGroup,
  type Report,
  type ReportView,
  type Revision,
  reconcile,
  resolveVersion,
  revisionNumber,
  sameShape,
  type TextRange,
} from "@keel-kit/documents";
import type {
  IconOf,
  MenuCommand,
  MenuItemProps,
  PrimitiveComponents,
  UiRegistry,
} from "@keel-kit/ui-contracts";
import { type ReactElement, type ReactNode, useLayoutEffect, useMemo, useState } from "react";
import { changes } from "./changes.tsx";
import { word } from "./copy.ts";
import type { ReportAdapters, ReportPanelProps } from "./index.ts";
import { type PersistedReportProps, persisted } from "./persisted.tsx";
import { versionLabel as label, resolveView, sections } from "./projection.ts";

interface ComparisonProps {
  before: Report;
  after: Report;
  beforeLabel?: Label;
  afterLabel?: Label;
}
export interface ReportUi {
  PersistedReport: (props: PersistedReportProps) => ReactElement;
  ReportPanel: (props: ReportPanelProps) => ReactElement;
  Comparison: (props: ComparisonProps) => ReactElement;
}
export function createReportUi<R extends UiRegistry>(
  ui: PrimitiveComponents<R, ReactNode>,
  adapters: ReportAdapters,
): ReportUi {
  const { Editor, Preview, ids } = adapters;
  type Action = MenuCommand<IconOf<R>>;
  type Item = MenuItemProps<IconOf<R>>;
  const { Decision, Diff, Range, CommentCard } = changes(ui, adapters);
  function Snapshot({ report }: { report: Report }) {
    return (
      <Editor
        Menu={ui.Menu}
        label={word("report")}
        value={report}
        readOnly
        anchors={[]}
        nextId={() => ids.next()}
        onChange={() => {}}
        onConflict={() => {}}
        onSelection={() => {}}
      />
    );
  }

  const Comparison = ({
    before,
    after,
    beforeLabel = word("before"),
    afterLabel = word("after"),
  }: ComparisonProps) => {
    const { Stack } = ui;
    const [expanded, expand] = useState(false);
    const edits = compareReports(before, after);
    const structure = !sameShape(before, after);
    const complete = structure || edits.some((edit) => edit.before === edit.after);
    return (
      <Stack gap={2}>
        {structure && <ui.Text role="headline" text={word("structure")} />}
        {(!structure || edits.length > 0) && (
          <Diff
            before={before}
            after={after}
            edits={edits}
            beforeLabel={beforeLabel}
            afterLabel={afterLabel}
          />
        )}
        {!complete && (
          <ui.Button
            variant="quiet"
            label={word(expanded ? "onlyChanges" : "fullVersions")}
            onPress={() => expand(!expanded)}
          />
        )}
        {(expanded || complete) && (
          <ui.Grid columns="fit" minColumn={250}>
            <ui.Card title={beforeLabel}>
              <Snapshot report={before} />
            </ui.Card>
            <ui.Card title={afterLabel}>
              <Snapshot report={after} />
            </ui.Card>
          </ui.Grid>
        )}
      </Stack>
    );
  };
  const Rendition = ({
    report,
    title,
    view,
    onView,
  }: {
    report: Report;
    title: Label;
    view: ReportView;
    onView: (v: ReportView) => void;
  }) => {
    const { Stack } = ui;
    const [failed, fail] = useState(false),
      [plain, show] = useState(false);
    const filter = view.filter ?? "";
    const update = (s: string) => onView({ ...view, filter: s });
    const content = sections(report, filter);
    return (
      <Stack>
        <ui.Text role="headline" text={title} />
        <ui.Field
          kind="text"
          label={word("filter")}
          value={filter}
          onInput={update}
          onChange={update}
        />
        {failed && <ui.Notice placement="inline" message={word("previewError")} />}
        {failed || plain ? (
          <Stack>
            {content.map((s, i) =>
              s.kind === "table" ? (
                <ui.Table
                  key={report.blocks[i]?.id}
                  label={title}
                  columns={(s.rows[0] ?? []).map((header, j) => ({
                    id: String(j),
                    label: { data: header },
                  }))}
                  rows={s.rows.slice(1).map((row, j) => ({
                    id: String(j),
                    cells: Object.fromEntries(row.map((cell, k) => [String(k), { data: cell }])),
                  }))}
                />
              ) : (
                <ui.Text
                  key={report.blocks[i]?.id}
                  role={s.kind === "heading" ? "title3" : "body"}
                  text={{ data: s.text }}
                />
              ),
            )}
            <ui.Button
              label={word("retry")}
              onPress={() => {
                fail(false);
                show(false);
              }}
            />
          </Stack>
        ) : (
          <>
            <Preview title={title} sections={content} onError={() => fail(true)} />
            <ui.Button label={word("fallback")} onPress={() => show(true)} />
          </>
        )}
      </Stack>
    );
  };
  type Layer = "review" | "history" | "comments" | "compare" | "restore" | "removeRow";
  function ReportPanel(props: ReportPanelProps) {
    const { Text } = ui;
    const version = resolveView(props.state, props.view);
    if (!version) return <Text text={word("missing")} />;
    return <OpenPanel {...props} version={version} />;
  }
  function OpenPanel(
    props: ReportPanelProps & { version: NonNullable<ReturnType<typeof resolveView>> },
  ) {
    const { state, view, command, onView, onSource, paused, version } = props;
    const readOnly = props.readOnly || !!paused;
    const [restoring, confirm] = useState<{ generation: number; revision: Revision }>();
    const [comparison, compare] = useState<string>(() => (view.revisionId ? "" : state.head));
    const [layer, show] = useState<Layer | undefined>(props.initialCompare ? "compare" : undefined);
    const [reviewTarget, setReviewTarget] = useState<string>();
    const [row, selectRow] = useState<{ description: string; remove: () => void }>();
    useLayoutEffect(() => {
      if (props.initialCompare) {
        compare(view.revisionId ? "" : state.head);
        show("compare");
      }
    }, [props.initialCompare]);
    const [note, setNote] = useState("");
    const [held, preserve] = useState<{ base: Report; input: Report }>();
    const local = held && reconcile(held.base, held.input, state.draft).report;
    const { text } = useLabel();
    const { saved, copy, projection } = version;
    const base = saved ?? draftRevision(state);
    const report = props.input ?? version.report;
    const reviewing = view.mode === "reviewing";
    const manual = editingSuggestion(state);
    const blocked =
      projection === null ||
      (!saved && reviewing && manual !== undefined && manual.base !== state.head);
    const preview = view.pane === "preview";
    const { pending, dirty } = documentStatus(state);
    const issues = saved?.conflicts ?? conflicts(state);
    const comparing =
      layer === "compare" ? resolveVersion(state, comparison || null)?.report : undefined;
    function open(revisionId?: string, approvedId?: string) {
      const next: ReportView = { ...view, pane: "report" };
      if (revisionId) next.revisionId = revisionId;
      else delete next.revisionId;
      if (approvedId) next.approvedId = approvedId;
      else delete next.approvedId;
      show(undefined);
      onView(next);
    }
    function select(selection: TextRange) {
      if (view.focus !== "editor" || !jsonEqual(view.selection, selection))
        onView({ ...view, selection, focus: "editor" });
    }
    const title = text(word("suggest"));
    const versionLabel = saved ? label(state, saved.id, copy?.id) : word("draft");
    const proposals = useMemo(() => {
      const titles = new Map<string, number>();
      const byChange = state.changes.map((change) =>
        change.groups.map((group) => {
          const n = (titles.get(group.title) ?? 0) + 1;
          titles.set(group.title, n);
          return { change, group, n };
        }),
      );
      return byChange.toReversed().flatMap((groups) =>
        groups.map(({ change, group, n }) => ({
          change,
          group,
          label:
            (titles.get(group.title) ?? 0) > 1
              ? word("duplicate", { title: group.title, n })
              : { data: group.title },
        })),
      );
    }, [state.changes]);
    const firstPending = proposals.find((p) => p.group.status === "pending");
    const requested =
      props.initialReview &&
      state.changes.find((item) => item.id === props.initialReview?.changeId);
    const requestedGroup =
      requested?.groups.find((item) => item.status === "pending") ?? requested?.groups[0];
    const current =
      layer === "review"
        ? proposals.find((p) => p.group.id === (reviewTarget ?? requestedGroup?.id))
        : (proposals.find((p) => p.group.id === view.groupId) ?? firstPending ?? proposals[0]);
    const index = current ? proposals.indexOf(current) : -1;
    const rendition = copy?.rendition;
    const editing = !saved && !preview;
    const selected = view.selection;
    const canComment =
      !readOnly &&
      !reviewing &&
      selected &&
      selected.from !== selected.to &&
      containsRange(state.draft, selected);
    const changeMode = (mode: ReportView["mode"]) => onView({ ...view, mode, focus: "editor" });
    function close() {
      show(undefined);
    }
    function inspect(id?: string) {
      setReviewTarget(id);
      show("review");
      if (id && view.groupId !== id) onView({ ...view, groupId: id });
    }
    useLayoutEffect(() => {
      if (!props.initialReview || !editing) return;
      inspect(requestedGroup?.id);
    }, [props.initialReview, editing]);
    function review() {
      const item = current?.group.status === "pending" ? current : (firstPending ?? current);
      if (item) inspect(item.group.id);
    }
    function inspectFirstPending() {
      if (firstPending) inspect(firstPending.group.id);
    }
    function add() {
      if (!canComment || !selected || !note.trim()) return;
      void command({
        kind: "comment",
        comment: { id: ids.next(), text: note.trim(), range: selected },
      }).then((ok) => {
        if (ok) setNote("");
      });
    }
    function showComparison(id: string) {
      compare(id);
      show("compare");
    }
    function originActions(revision: Revision): Action[] {
      if (!onSource) return [];
      const number = revisionNumber(state, revision.id);
      return revision.origins.map((origin, i) => ({
        id: "source-" + i,
        label:
          revision.origins.length > 1
            ? word("sources", { n: i + 1, revision: number })
            : word("source", { revision: number }),
        icon: "link",
        run: () => {
          close();
          onSource(origin, revision.id);
        },
      }));
    }
    function previewRestore(revision: Revision) {
      confirm({ generation: state.generation, revision });
      show("restore");
    }
    function versionActions(revision: Revision, approvedId?: string): Item[] {
      const actions: Item[] = [];
      if (layer === "history")
        actions.push({ id: "open", label: word("open"), run: () => open(revision.id, approvedId) });
      if (props.revisionLink)
        actions.push({
          id: "copy-link",
          icon: "copy",
          label: word("copyLink"),
          copy: props.revisionLink(state.id, revision.id, approvedId),
        });
      actions.push(...originActions(revision), {
        id: "compare",
        label: word("compare"),
        run: () => showComparison(saved === revision ? "" : revision.id),
      });
      if (!readOnly) {
        actions.push({
          id: "restore",
          label: word(approvedId ? "newCopy" : "restore"),
          icon: "undo",
          run: () => previewRestore(revision),
        });
        if (!approvedId && !state.approved.some((c) => c.revisionId === revision.id)) {
          actions.push({
            id: "approve",
            icon: "lock",
            label: word("approve"),
            disabled: revision.conflicts.length > 0,
            run: () => {
              const copyId = ids.next();
              void command({ kind: "approve", revisionId: revision.id, copyId }).then((ok) => {
                if (ok) open(revision.id, copyId);
              });
            },
          });
        }
      }
      return actions;
    }
    function historyItem(revision: Revision, approvedId?: string) {
      const caption = label(state, revision.id, approvedId);
      return (
        <ui.Menu
          key={approvedId ?? revision.id}
          surface="revision"
          label={word("revisionActions", { title: text(caption) })}
          items={versionActions(revision, approvedId)}
        >
          <ui.Button
            label={caption}
            icon={approvedId ? "lock" : "clock"}
            variant={saved === revision && approvedId === view.approvedId ? "tinted" : "quiet"}
            onPress={() => open(revision.id, approvedId)}
          />
        </ui.Menu>
      );
    }
    const save: Action = {
      id: "save",
      label: word("save"),
      disabled: readOnly,
      run: () => {
        void command({ kind: "save", revisionId: ids.next() });
      },
    };
    const source = base && (saved || !projection) ? originActions(base) : [];
    const actions: Item[] = [];
    if (editing && !readOnly) {
      actions.push(save, {
        id: "mode",
        icon: "edit",
        label: word(reviewing ? "switchEditing" : "switchReviewing"),
        run: () => changeMode(reviewing ? "editing" : "reviewing"),
      });
    }
    actions.push(
      { id: "history", icon: "clock", label: word("history"), run: () => show("history") },
      {
        id: "preview",
        label: word(preview ? "back" : "preview"),
        run: () => onView({ ...view, pane: preview ? "report" : "preview" }),
      },
    );
    if (saved) actions.push(...versionActions(saved, view.approvedId));
    else
      actions.push(...source, {
        id: "compare",
        label: word("compare"),
        run: () => showComparison(state.head),
      });
    if (editing) {
      if (current) actions.push({ id: "changes", label: word("reviewAll"), run: review });
      actions.push({ id: "comments", label: word("comments"), run: () => show("comments") });
    }
    const caption = saved
      ? versionLabel
      : word(reviewing ? "reviewingOn" : "draftOn", {
          n: revisionNumber(state, state.restoredFrom ?? state.head),
        });
    const ready = view.focus === "editor" && !readOnly && !layer;
    const recovery = issues.length
      ? state.revisions.findLast(
          (revision) =>
            !revision.conflicts.length &&
            !revision.groupIds.length &&
            revision.generation < (saved?.generation ?? state.generation),
        )
      : undefined;
    function disputed(id: string) {
      const group = findGroup(state, id);
      if (!group) return text(word("stale"));
      const claim = claimValues(state, id).join(" · ") || group.title;
      const supporting = changeGroups(state).filter(
        (g) => group.dependsOn?.includes(g.id) || g.affects?.includes(group.id),
      );
      const values = supporting
        .flatMap((g) => claimValues(state, g.id))
        .filter(Boolean)
        .join(" · ");
      return values ? text(word("disputed", { claim, values })) : claim;
    }
    return (
      <ui.Stack gap={3}>
        <ui.Menu surface="report" label={word("more")} items={actions}>
          <ui.Bar
            edge="top"
            leading={<ui.Tag label={caption} />}
            {...(saved
              ? { title: word("readOnly") }
              : props.backup && { title: word(props.backup) })}
          >
            {base && source.length === 1 && source[0] && (
              <ui.Button
                variant="quiet"
                size="sm"
                icon="link"
                label={word("sourceShort", { revision: revisionNumber(state, base.id) })}
                onPress={source[0].run}
              />
            )}
            {saved ? (
              <ui.Button size="sm" label={word("resume")} onPress={() => open()} />
            ) : preview ? (
              <ui.Button
                size="sm"
                label={word("back")}
                onPress={() => onView({ ...view, pane: "report" })}
              />
            ) : pending > 0 ? (
              <ui.Button size="sm" label={word("reviewCount", { n: pending })} onPress={review} />
            ) : (
              !readOnly && <ui.Button size="sm" label={save.label} onPress={save.run} />
            )}
          </ui.Bar>
        </ui.Menu>
        {issues.length > 0 && (
          <ui.Stack gap={1}>
            <ui.Notice
              placement="inline"
              title={word("blocked")}
              message={{ data: issues.map(disputed).join(" ") }}
              {...(recovery &&
                !readOnly && {
                  action: {
                    label: word("recover", { n: revisionNumber(state, recovery.id) }),
                    onPress: () => previewRestore(recovery),
                  },
                })}
            />
            <ui.Text role="footnote" text={word("resolveHint")} />
          </ui.Stack>
        )}
        {editing && reviewing && (
          <ui.Notice
            placement="inline"
            message={word(blocked ? "stale" : "reviewHint")}
            action={{ label: word("switchEditing"), onPress: () => changeMode("editing") }}
          />
        )}
        {editing && state.comments.some((c) => !c.range) && (
          <ui.Notice
            placement="inline"
            message={word("unanchored")}
            action={{ label: word("comments"), onPress: () => show("comments") }}
          />
        )}
        {preview ? (
          <Rendition
            title={word("previewTitle", {
              title: rendition?.title ?? state.title,
              version: text(versionLabel),
            })}
            report={report}
            view={view}
            onView={onView}
          />
        ) : (
          <ui.Inset space={1} readable>
            <ui.Stack gap={3}>
              <Editor
                Menu={ui.Menu}
                value={report}
                readOnly={!!saved || props.readOnly || (blocked && !props.input) || !!local}
                label={word("report")}
                nextId={() => ids.next()}
                selection={view.selection}
                focus={ready}
                onSelection={select}
                onRemoveRow={(description, remove) => {
                  selectRow({ description, remove });
                  show("removeRow");
                }}
                {...(!saved &&
                  !readOnly &&
                  !reviewing && {
                    onComment: (range: TextRange) => {
                      select(range);
                      show("comments");
                    },
                    onSuggest: (range: TextRange) =>
                      onView({ ...view, mode: "reviewing", selection: range, focus: "editor" }),
                  })}
                anchors={saved ? [] : (projection?.comments ?? state.comments)}
                onConflict={(input) => preserve({ base: state.draft, input })}
                onChange={(updated, mappings) =>
                  void command(
                    reviewing
                      ? {
                          kind: "suggest",
                          id: manual?.id ?? ids.next(),
                          title,
                          report: updated,
                          mappings,
                        }
                      : { kind: "edit", report: updated, mappings },
                  )
                }
              />
              {local && (
                <ui.Card title={word("conflict")}>
                  <Comparison
                    before={state.draft}
                    after={local}
                    beforeLabel={word("remote")}
                    afterLabel={word("mine")}
                  />
                  <ui.Button
                    label={word("use")}
                    disabled={readOnly || !!manual}
                    onPress={() =>
                      void command({ kind: "suggest", id: ids.next(), title, report: local }).then(
                        (ok) => {
                          if (ok) preserve(undefined);
                        },
                      )
                    }
                  />
                  <ui.Button label={word("discard")} onPress={() => preserve(undefined)} />
                </ui.Card>
              )}
              {editing && firstPending && (
                <ui.Menu
                  label={word("changeActions")}
                  surface="changes"
                  items={[{ id: "changes", label: word("reviewAll"), run: inspectFirstPending }]}
                >
                  <ui.Notice
                    placement="inline"
                    tone="info"
                    title={word("changes", { n: pending })}
                    message={pending === 1 ? firstPending.label : word("saveHelp")}
                    action={{ label: word("reviewAll"), onPress: inspectFirstPending }}
                  />
                </ui.Menu>
              )}
              <ui.Inline wrap gap={1}>
                {editing && !!state.comments.length && (
                  <ui.Button
                    label={word("commentCount", { n: state.comments.length })}
                    variant="quiet"
                    size="sm"
                    onPress={() => show("comments")}
                  />
                )}
                {editing && pending > 0 && !readOnly && (
                  <ui.Button label={save.label} variant="secondary" size="sm" onPress={save.run} />
                )}
                {editing && pending === 0 && current && (
                  <ui.Button label={word("reviewAll")} variant="quiet" size="sm" onPress={review} />
                )}
                {source.length > 1 &&
                  source.map((action) => (
                    <ui.Button
                      key={action.id}
                      label={action.label}
                      variant="quiet"
                      size="sm"
                      icon="link"
                      onPress={action.run}
                    />
                  ))}
                {editing && base && !dirty && (
                  <ui.Button
                    label={word("openSaved", { n: revisionNumber(state, base.id) })}
                    variant="quiet"
                    size="sm"
                    onPress={() => open(base.id)}
                  />
                )}
              </ui.Inline>
            </ui.Stack>
          </ui.Inset>
        )}
        {layer && (
          <ui.Sheet
            title={word(layer === "review" ? "reviewAll" : layer)}
            kind={layer === "restore" || layer === "removeRow" ? "confirm" : "modal"}
            open
            readable
            initialFocus="content"
            onDismiss={close}
          >
            <ui.Inset space={1} readable>
              <ui.Stack gap={3}>
                {layer === "history" && (
                  <>
                    {state.revisions.toReversed().map((r) => historyItem(r))}
                    {state.approved.map((approved) => {
                      const revision = resolveVersion(
                        state,
                        approved.revisionId,
                        approved.id,
                      )?.saved;
                      return revision && historyItem(revision, approved.id);
                    })}
                  </>
                )}
                {layer === "removeRow" && row && (
                  <>
                    <ui.Text text={{ data: row.description }} />
                    <ui.Button
                      variant="danger"
                      label={word("removeRow")}
                      disabled={readOnly}
                      onPress={() => {
                        row.remove();
                        close();
                      }}
                    />
                  </>
                )}
                {layer === "restore" &&
                  restoring &&
                  (restoring.generation !== state.generation ? (
                    <ui.Notice placement="inline" message={word("stale")} />
                  ) : (
                    <>
                      <ui.Text role="headline" text={label(state, restoring.revision.id)} />
                      <ui.Text role="body" text={word(dirty ? "replaceHint" : "replaceSaved")} />
                      <Comparison
                        before={state.draft}
                        after={restoring.revision.report}
                        beforeLabel={word("draftBefore")}
                        afterLabel={word("restored")}
                      />
                      <ui.Button
                        variant="danger"
                        disabled={readOnly}
                        label={word("replace")}
                        onPress={() =>
                          void command({
                            kind: "restore",
                            revisionId: restoring.revision.id,
                            ...(dirty && { replaceDraft: true, recoveryRevisionId: ids.next() }),
                          }).then((ok) => {
                            if (ok) open();
                          })
                        }
                      />
                    </>
                  ))}
                {layer === "compare" && comparing && (
                  <>
                    <ui.Field
                      kind="select"
                      label={word("against")}
                      value={comparison}
                      options={[
                        { value: "", label: word("draft") },
                        ...state.revisions.map((r) => ({
                          value: r.id,
                          label: label(state, r.id),
                        })),
                      ]}
                      onChange={compare}
                    />
                    <Comparison
                      before={comparing}
                      after={report}
                      beforeLabel={comparison ? label(state, comparison) : word("draft")}
                      afterLabel={versionLabel}
                    />
                  </>
                )}
                {layer === "review" && !current && (
                  <ui.Notice placement="inline" message={word("missingProposal")} />
                )}
                {layer === "review" && current && (
                  <>
                    <ui.Field
                      kind="select"
                      label={word("changeIndex", { n: index + 1, total: proposals.length })}
                      value={current.group.id}
                      options={proposals.map((p) => ({ value: p.group.id, label: p.label }))}
                      onChange={inspect}
                    />
                    <ui.Inline wrap gap={1}>
                      <ui.Button
                        variant="quiet"
                        icon="arrow-left"
                        iconOnly
                        label={word("previous")}
                        disabled={!index}
                        onPress={() => {
                          const prior = proposals[index - 1];
                          if (prior) inspect(prior.group.id);
                        }}
                      />
                      <ui.Tag label={word(current.group.status)} />
                      <ui.Button
                        variant="quiet"
                        icon="arrow-right"
                        iconOnly
                        label={word("following")}
                        disabled={index === proposals.length - 1}
                        onPress={() => {
                          const next = proposals[index + 1];
                          if (next) inspect(next.group.id);
                        }}
                      />
                    </ui.Inline>
                    <Decision
                      key={JSON.stringify([state.generation, current.group.id])}
                      {...props}
                      readOnly={readOnly}
                      group={current.group}
                      change={current.change}
                      onDone={close}
                    />
                  </>
                )}
                {layer === "comments" && (
                  <>
                    {view.mode === "editing" && !readOnly && (
                      <>
                        {canComment ? (
                          <Range report={state.draft} range={selected} />
                        ) : (
                          <ui.Text role="footnote" text={word("pickRange")} />
                        )}
                        <ui.Field
                          kind="text"
                          label={word("note")}
                          value={note}
                          onInput={setNote}
                          onChange={setNote}
                          onSubmit={add}
                        />
                        <ui.Button
                          disabled={!canComment || !note.trim()}
                          label={word("add")}
                          onPress={add}
                        />
                      </>
                    )}
                    {state.comments.map((c) => {
                      const locate: Action = {
                        id: "locate",
                        label: word("locate"),
                        disabled: reviewing || !c.range,
                        run: () => {
                          if (c.range && !reviewing) {
                            close();
                            onView({ ...view, selection: { ...c.range }, focus: "editor" });
                          }
                        },
                      };
                      const attach: Action = {
                        id: "attach",
                        icon: "attach",
                        label: word("attach"),
                        disabled: !canComment,
                        run: () => {
                          if (canComment && selected)
                            void command({ kind: "reattach", commentId: c.id, range: selected });
                        },
                      };
                      const items: Action[] = [];
                      if (c.range) items.push(locate);
                      if (!readOnly) items.push(attach);
                      return (
                        <CommentCard key={c.id} comment={c} actions={items}>
                          <Range report={state.draft} range={c.range} />
                        </CommentCard>
                      );
                    })}
                  </>
                )}
                <ui.Button
                  label={word(layer === "restore" || layer === "removeRow" ? "cancel" : "close")}
                  variant="secondary"
                  onPress={close}
                />
              </ui.Stack>
            </ui.Inset>
          </ui.Sheet>
        )}
      </ui.Stack>
    );
  }
  return {
    ReportPanel,
    Comparison,
    PersistedReport: persisted(ui, adapters, { ReportPanel, Comparison }),
  };
}
