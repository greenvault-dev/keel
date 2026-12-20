import { jsonEqual } from "@keel-kit/base";
import type { Label } from "@keel-kit/copy";
import { useLabel } from "@keel-kit/copy/react";
import {
  changeGroups,
  claimValues,
  conflicts,
  containsRange,
  documentStatus,
  draftRevision,
  editingSuggestion,
  findGroup,
  type Origin,
  type Report,
  type ReportView,
  type Revision,
  revisionNumber,
  type TextRange,
} from "@keel-kit/documents";
import type { PrimitiveComponents, UiRegistry } from "@keel-kit/ui-contracts";
import { type ReactElement, type ReactNode, useState } from "react";
import { changes } from "./changes.tsx";
import { word } from "./copy.ts";
import type { ReportAdapters, ReportPanelProps } from "./index.ts";
import { type PersistedReportProps, persisted } from "./persisted.tsx";
import { versionLabel as label, resolveVersion, resolveView, sections } from "./projection.ts";
import { reconcile } from "./reconcile.ts";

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
  const { Decision, Diff, Range } = changes(ui, adapters);
  function Snapshot({ report }: { report: Report }) {
    return (
      <Editor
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
    const { Grid } = ui;
    return (
      <ui.Stack>
        <Grid columns="fit" minColumn={250}>
          <ui.Card title={beforeLabel}>
            <Snapshot report={before} />
          </ui.Card>
          <ui.Card title={afterLabel}>
            <Snapshot report={after} />
          </ui.Card>
        </Grid>
        <Diff before={before} after={after} beforeLabel={beforeLabel} afterLabel={afterLabel} />
      </ui.Stack>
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
  function Comments({ state, command, readOnly, view, onView }: ReportPanelProps) {
    const [note, set] = useState("");
    const range = view.selection;
    const disabled =
      readOnly ||
      view.mode === "reviewing" ||
      !range ||
      range.from === range.to ||
      !containsRange(state.draft, range);
    function add() {
      if (!disabled && range && note.trim())
        void command({
          kind: "comment",
          comment: { id: ids.next(), text: note.trim(), range },
        }).then((ok) => {
          if (ok) set("");
        });
    }
    return (
      <ui.Section label={word("comments")}>
        {state.comments.map((c) => (
          <ui.Card key={c.id} title={{ data: c.text }}>
            <Range report={state.draft} range={c.range} />
            <ui.Inline wrap>
              {c.range && (
                <ui.Button
                  variant="quiet"
                  label={word("locate")}
                  disabled={view.mode === "reviewing"}
                  onPress={() =>
                    c.range && onView({ ...view, selection: { ...c.range }, focus: "editor" })
                  }
                />
              )}
              <ui.Button
                variant="quiet"
                disabled={disabled}
                label={word("attach")}
                onPress={() => range && void command({ kind: "reattach", commentId: c.id, range })}
              />
            </ui.Inline>
          </ui.Card>
        ))}
        {view.mode === "editing" && (
          <ui.Inline wrap>
            <ui.Field
              kind="text"
              label={word("note")}
              value={note}
              onInput={set}
              onChange={set}
              onSubmit={add}
            />
            <ui.Button
              variant="secondary"
              disabled={disabled || !note.trim()}
              label={word("add")}
              onPress={add}
            />
          </ui.Inline>
        )}
      </ui.Section>
    );
  }
  function ReportPanel(props: ReportPanelProps) {
    const { state, view, command, onView, onSource, paused } = props;
    const readOnly = props.readOnly || !!paused;
    const [restoring, confirm] = useState<{ generation: number; revision: Revision }>();
    const [comparison, compare] = useState<string>();
    const [held, preserve] = useState<{ base: Report; input: Report }>();
    const local = held && reconcile(held.base, held.input, state.draft).report;
    const [history, show] = useState(false);
    const { text } = useLabel();
    const version = resolveView(state, view);
    if (!version) return <ui.Text text={word("missing")} />;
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
      comparison === undefined ? undefined : resolveVersion(state, comparison || null)?.report;
    function open(revisionId?: string, approvedId?: string) {
      const next: ReportView = { ...view, pane: "report" };
      if (revisionId) next.revisionId = revisionId;
      else delete next.revisionId;
      if (approvedId) next.approvedId = approvedId;
      else delete next.approvedId;
      confirm(undefined);
      compare(undefined);
      show(false);
      onView(next);
    }
    function source(origin: Origin, revisionId: string, caption: Label) {
      if (!onSource) return null;
      return (
        <ui.Button
          key={JSON.stringify(origin)}
          variant="quiet"
          label={caption}
          onPress={() => onSource(origin, revisionId)}
        />
      );
    }
    function select(selection: TextRange) {
      if (view.focus !== "editor" || !jsonEqual(view.selection, selection))
        onView({ ...view, selection, focus: "editor" });
    }
    function toggle(groupId: string) {
      const next = { ...view };
      if (next.groupId === groupId) delete next.groupId;
      else next.groupId = groupId;
      onView(next);
    }
    const title = text(word("suggest"));
    const versionLabel = saved ? label(state, saved.id, copy?.id) : word("draft");
    const groups = changeGroups(state);
    const rendition = copy?.rendition;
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
      const supporting = groups.filter(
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
        <ui.Inline wrap gap={2}>
          <ui.Text role="headline" text={versionLabel} />
          {saved || props.readOnly ? (
            <ui.Tag label={word("readOnly")} />
          ) : (
            !preview &&
            (["editing", "reviewing"] as const).map((mode) => (
              <ui.Button
                key={mode}
                variant={mode === view.mode ? "tinted" : "quiet"}
                disabled={paused ?? false}
                label={word(mode)}
                onPress={() => onView({ ...view, mode })}
              />
            ))
          )}
          {saved ? (
            <ui.Button variant="primary" label={word("resume")} onPress={() => open()} />
          ) : (
            !preview && (
              <ui.Button
                variant="primary"
                disabled={readOnly}
                label={word("save")}
                onPress={() => {
                  const revisionId = ids.next();
                  void command({ kind: "save", revisionId }).then((ok) => {
                    if (ok) open(revisionId);
                  });
                }}
              />
            )
          )}
          <ui.Button
            variant="secondary"
            label={word(preview ? "back" : "preview")}
            onPress={() => onView({ ...view, pane: preview ? "report" : "preview" })}
          />
          <ui.Button
            variant={history ? "tinted" : "quiet"}
            label={word("history")}
            onPress={() => show(!history)}
          />
        </ui.Inline>
        {history && (
          <ui.Card title={word("history")}>
            <ui.Stack gap={2}>
              <ui.Inline wrap>
                {state.revisions.toReversed().map((r) => (
                  <ui.Button
                    key={r.id}
                    label={label(state, r.id)}
                    variant={r === saved ? "tinted" : "secondary"}
                    onPress={() => open(r.id)}
                  />
                ))}
              </ui.Inline>
              {state.approved.map((c) => (
                <ui.Button
                  key={c.id}
                  variant="tinted"
                  label={label(state, c.revisionId, c.id)}
                  onPress={() => open(c.revisionId, c.id)}
                />
              ))}
            </ui.Stack>
          </ui.Card>
        )}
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
                    onPress: () => confirm({ generation: state.generation, revision: recovery }),
                  },
                })}
            />
            <ui.Text role="footnote" text={word("resolveHint")} />
          </ui.Stack>
        )}
        {saved && (
          <ui.Inline wrap>
            {!view.approvedId && !state.approved.some((c) => c.revisionId === saved.id) && (
              <ui.Button
                variant="secondary"
                disabled={readOnly || issues.length > 0}
                label={word("approve")}
                onPress={() => {
                  const copyId = ids.next();
                  void command({ kind: "approve", revisionId: saved.id, copyId }).then((ok) => {
                    if (ok) open(saved.id, copyId);
                  });
                }}
              />
            )}
            <ui.Button
              disabled={readOnly}
              label={word(view.approvedId ? "newCopy" : "restore")}
              onPress={() => confirm({ generation: state.generation, revision: saved })}
            />
          </ui.Inline>
        )}
        {restoring?.generation === state.generation && (
          <ui.Card title={word(dirty ? "replaceHint" : "replaceSaved")}>
            <ui.Text role="headline" text={label(state, restoring.revision.id)} />
            <Comparison
              before={state.draft}
              after={restoring.revision.report}
              beforeLabel={word("draftBefore")}
              afterLabel={word("restored")}
            />
            <ui.Inline wrap>
              <ui.Button label={word("cancel")} onPress={() => confirm(undefined)} />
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
            </ui.Inline>
          </ui.Card>
        )}
        {!saved && !preview && reviewing && (
          <ui.Notice placement="inline" message={word(blocked ? "stale" : "reviewHint")} />
        )}
        {!saved && state.comments.some((c) => !c.range) && (
          <ui.Notice placement="inline" message={word("unanchored")} />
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
          <>
            <Editor
              value={report}
              readOnly={!!saved || props.readOnly || (blocked && !props.input) || !!local}
              label={word("report")}
              nextId={() => ids.next()}
              selection={view.selection}
              focus={view.focus === "editor" && !readOnly}
              onSelection={select}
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
          </>
        )}
        <ui.Inline wrap>
          {!onSource ? null : base?.origins.length && (saved || !projection) ? (
            base.origins.map((origin, i) =>
              source(
                origin,
                base.id,
                base.origins.length > 1
                  ? word("sources", { n: i + 1, revision: revisionNumber(state, base.id) })
                  : word("source", { revision: revisionNumber(state, base.id) }),
              ),
            )
          ) : (
            <ui.Text role="footnote" text={word("manual")} />
          )}
          <ui.Button
            variant="quiet"
            label={word("compare")}
            onPress={() =>
              compare(comparison === undefined ? (saved ? "" : state.head) : undefined)
            }
          />
        </ui.Inline>
        {comparing && (
          <ui.Card title={word("compare")}>
            <ui.Field
              kind="select"
              label={word("against")}
              value={comparison ?? ""}
              options={[
                { value: "", label: word("draft") },
                ...state.revisions.map((r) => ({ value: r.id, label: label(state, r.id) })),
              ]}
              onChange={compare}
            />
            <Comparison
              before={comparing}
              after={report}
              beforeLabel={comparison ? label(state, comparison) : word("draft")}
              afterLabel={versionLabel}
            />
            <ui.Button label={word("close")} onPress={() => compare(undefined)} />
          </ui.Card>
        )}
        {!saved && !preview && (
          <>
            <ui.Divider />
            <ui.Section label={word("changes", { n: pending })}>
              {pending > 0 && <ui.Text role="footnote" text={word("saveHelp")} />}
              {state.changes.toReversed().flatMap((change) =>
                change.groups.map((group) => {
                  const selected = group.id === view.groupId;
                  const same = groups.filter((g) => g.title === group.title);
                  return (
                    <ui.Stack key={group.id} gap={1}>
                      <ui.Inline wrap>
                        <ui.Button
                          label={
                            same.length > 1
                              ? word("duplicate", {
                                  title: group.title,
                                  n: same.indexOf(group) + 1,
                                })
                              : { data: group.title }
                          }
                          variant={selected ? "tinted" : "secondary"}
                          onPress={() => toggle(group.id)}
                        />
                        <ui.Tag label={word(group.status)} />
                      </ui.Inline>
                      {selected && (
                        <>
                          {change.origin &&
                            source(change.origin, change.base, word("changeSource"))}
                          <Decision
                            key={state.generation}
                            {...props}
                            readOnly={readOnly}
                            group={group}
                          />
                        </>
                      )}
                    </ui.Stack>
                  );
                }),
              )}
            </ui.Section>
            <Comments {...props} readOnly={readOnly} />
          </>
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
