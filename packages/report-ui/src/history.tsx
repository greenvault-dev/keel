/* oxlint-disable unicorn/consistent-function-scoping -- the parts draw with the binding's primitives, and the rule does not see a use in a tag name */
import { jsonEqual } from "@keel-kit/base";
import type { Label } from "@keel-kit/copy";
import { useFormatter, useLabel } from "@keel-kit/copy/react";
import {
  conflicts,
  type DocumentState,
  documentStatus,
  draftRevision,
  isResult,
  presentationOf,
  type ReportView,
  type Revision,
  resolveVersion,
  revisionNumber,
  savedRevisions,
  workbookTable,
} from "@keel-kit/documents";
import { type IconOf, type MenuItemProps, type UiRegistry, uiWord } from "@keel-kit/ui-contracts";
import { type ReactElement, useLayoutEffect, useMemo, useRef, useState } from "react";
import { openChanges } from "./change-list.ts";
import {
  type changes,
  type PartProps,
  type ReportPrimitives,
  told,
  useReport,
  type VersionProps,
} from "./changes.tsx";
import { type Claim, claimsOf } from "./claims.ts";
import { versionCommands } from "./commands.ts";
import type { ComparisonProps } from "./comparison.tsx";
import { word } from "./copy.ts";
import type { ReportAdapters } from "./index.ts";
import type { ReportParts } from "./parts.tsx";
import { resolveView } from "./projection.ts";
import type { OpenReport, ReportLayer } from "./report.ts";
import { useReview } from "./review.ts";
import { showDraft, useShow, useShown, useWay } from "./shown.ts";
import { Question, Spot } from "./spot.tsx";
import {
  approvalOf,
  approveNotes,
  comparisonStart,
  listedRevisions,
  numberOf,
  restoreNotes,
  versionLabel,
  wordsOf,
} from "./versions.ts";

export interface VersionComparisonProps extends Pick<VersionProps, "report" | "resultName"> {
  /** The versions to begin with. Null is the draft. Without them it compares the latest revision that differs from the
   * draft with the draft. */
  from?: string | null;
  to?: string | null;
  sideBySide?: boolean;
}
export interface RestoreCardProps extends PartProps, Pick<VersionProps, "resultName"> {
  revisionId: string;
  /** The answer was no, or it is done. */
  onDone?: (restored: boolean) => void;
}
export type ReportStatusProps = VersionProps;
export interface ReportLayersProps extends VersionProps {
  /** Which layers it shows. It leaves the others alone, for a place of your own. Default all. */
  shows?: readonly ReportLayer["kind"][];
}
export interface HistoryParts {
  /** State, main action and menu of the report, to put into the header of a pane. */
  ReportStatus: (props: ReportStatusProps) => ReactElement;
  /** The draft, every saved version and the results of tasks, newest first. */
  HistoryList: (props: VersionProps) => ReactElement;
  /** What changed between two versions, with a choice of both. */
  VersionComparison: (props: VersionComparisonProps) => ReactElement;
  /** What restoring a revision changes and keeps, and the button to do it. */
  RestoreCard: (props: RestoreCardProps) => ReactElement;
  /** Shows what `openLayer` opened, in a sheet. */
  ReportLayers: (props: ReportLayersProps) => ReactElement;
}

/** The view of another version. Selection and place belong to the text that was left. */
function viewOf(view: ReportView, revisionId?: string, approvedId?: string): ReportView {
  return {
    pane: "report",
    mode: view.mode,
    ...(revisionId && { revisionId }),
    ...(approvedId && { approvedId }),
  };
}
/** Closes a layer, and with a list also what it had open. */
function closeLayer(report: OpenReport, { kind }: ReportLayer) {
  if (kind === "changes" || kind === "comments") report.close();
  report.openLayer(null);
}

export function historyParts<R extends UiRegistry>(
  ui: ReportPrimitives<R>,
  Comparison: (props: ComparisonProps) => ReactElement,
  { ChangeList, CommentList }: Pick<ReportParts, "ChangeList" | "CommentList">,
  { useAnswer, useSay, Line }: ReturnType<typeof changes<R>>,
  Export: ReportAdapters["Export"],
): HistoryParts {
  type Item = MenuItemProps<IconOf<R>>;
  const useNarrow = ui.useNarrow ?? (() => false);
  const useTouch = ui.useTouch ?? (() => false);

  /** The commands for each version, the same in the list and in the header. */
  function useCommands(props: VersionProps) {
    const { report, view, onView, onSource, revisionLink, readOnly } = props;
    const { state, failure } = useReport(report);
    useWay(report, view, onView);
    const openVersion = (revisionId?: string, approvedId?: string) => {
      report.openLayer(null);
      onView(viewOf(view, revisionId, approvedId));
    };
    function commands(revision: Revision, approvedId?: string, open?: () => void): Item[] {
      const { id } = revision;
      const origin = revision.origins.at(-1);
      const writes = !readOnly && !failure;
      const approved = approvedId || state?.approved.some((c) => c.revisionId === id);
      return versionCommands({
        open,
        compare: () => report.openLayer({ kind: "compare", from: id, to: null }),
        source: origin && onSource && (() => onSource(origin, id)),
        link: state && revisionLink?.(state.id, id, approvedId),
        ...(writes && {
          restore: () => report.openLayer({ kind: "restore", revisionId: id }),
          ...(!approved &&
            !isResult(revision) && {
              approve: () => report.openLayer({ kind: "approve", revisionId: id }),
            }),
        }),
      });
    }
    return { commands, openVersion };
  }

  /** When a version was saved, and why if the person did not ask for it. */
  function useSaved(state: DocumentState | undefined) {
    const formatter = useFormatter();
    const { text } = useLabel();
    return ({ at, reason }: Revision): Label | undefined => {
      const time = at === undefined ? undefined : new Date(at);
      const clock = time && formatter.time(time, "clock");
      const day = time && formatter.time(time, "compact");
      const facts = [
        clock &&
          day &&
          (day === clock ? word("today", { time: clock }) : word("atTime", { day, time: clock })),
        state && reason?.kind === "kept"
          ? wordsOf(
              state,
              reason.before,
              (n) => word("reasonKept", { n }),
              word("reasonKeptResult"),
            )
          : undefined,
      ].flatMap((fact) => (fact ? [text(fact)] : []));
      return facts.length ? { data: facts.join(" · ") } : undefined;
    };
  }
  function HistoryList(props: VersionProps) {
    const { report, view, resultName } = props;
    const { state } = useReport(report);
    const { text } = useLabel();
    const { commands, openVersion } = useCommands(props);
    const savedAt = useSaved(state);
    useShow(report, "history");
    if (!state) return <ui.Text text={word("loading")} />;
    const { Icon, Tag, Inline } = ui;
    const here = <Icon icon="check" size="sm" label={word("shownNow")} />;
    const latest = state.approved.at(-1);
    return (
      <ui.Stack gap={0}>
        <Line
          title={word("draft")}
          about={report.get().pending ? word("saving") : undefined}
          end={!view.revisionId && here}
          onPress={() => openVersion()}
        />
        {listedRevisions(state)
          .toReversed()
          .map((revision) => {
            const { id } = revision;
            const copy = approvalOf(state, id);
            const label = versionLabel(state, id, { resultName });
            const open = () => openVersion(id, copy?.id);
            return (
              <ui.Menu
                key={id}
                surface="revision"
                more="on-demand"
                label={word("revisionActions", { title: text(label) })}
                items={commands(revision, copy?.id, open)}
              >
                <ui.Stack gap={0}>
                  <Line
                    title={label}
                    about={savedAt(revision)}
                    end={
                      <Inline gap={2}>
                        {copy && (
                          <Tag
                            label={word(copy === latest ? "tagApproved" : "tagSuperseded")}
                            tone={copy === latest ? "success" : "neutral"}
                          />
                        )}
                        {view.revisionId === id && here}
                      </Inline>
                    }
                    onPress={open}
                  />
                </ui.Stack>
              </ui.Menu>
            );
          })}
      </ui.Stack>
    );
  }

  function VersionComparison({
    report,
    from,
    to = null,
    sideBySide,
    resultName,
  }: VersionComparisonProps) {
    const { state } = useReport(report);
    const [picked, pick] = useState<{ from?: string | null; to: string | null }>({
      ...(from !== undefined && { from }),
      to,
    });
    if (!state) return <ui.Text text={word("loading")} />;
    const chosen = {
      from: picked.from === undefined ? comparisonStart(state) : picked.from,
      to: picked.to,
    };
    const [before, after] = [chosen.from, chosen.to].map((id) => resolveVersion(state, id)?.report);
    const options = [
      null,
      ...listedRevisions(state)
        .toReversed()
        .map((r) => r.id),
    ].map((id) => ({
      value: id ?? "",
      label: versionLabel(state, id, { resultName }),
    }));
    const field = (side: "from" | "to") => (
      <ui.Field
        kind="select"
        label={word(side === "from" ? "before" : "after")}
        value={chosen[side] ?? ""}
        options={options}
        onChange={(id) => pick({ ...chosen, [side]: id || null })}
      />
    );
    return (
      <ui.Stack gap={3}>
        <ui.Grid columns={2}>
          {field("from")}
          {field("to")}
        </ui.Grid>
        {before && after ? (
          <Comparison
            before={before}
            after={after}
            beforeLabel={versionLabel(state, chosen.from, { resultName })}
            afterLabel={versionLabel(state, chosen.to, { resultName })}
            {...(sideBySide && { sideBySide })}
          />
        ) : (
          <ui.Text text={word("missing")} />
        )}
      </ui.Stack>
    );
  }

  function useRestore({ report, revisionId, readOnly, onDone, resultName }: RestoreCardProps) {
    const { state, failure } = useReport(report);
    const { said, busy, held, ask } = useAnswer(report, revisionId);
    const say = useSay();
    const touch = useTouch();
    const revision = state && resolveVersion(state, revisionId)?.saved;
    const notes = useMemo(
      () => (state ? restoreNotes(state, revisionId) : []),
      [state, revisionId],
    );
    /** Undo does not take this back, so the message names the revision that does. */
    function done() {
      const { state: now } = report.get();
      const last = now && savedRevisions(now).at(-1);
      onDone?.(true);
      // What was restored is the draft now, so that is what the page shows, wherever the question stood.
      showDraft(report, !touch);
      if (!now || !last) return;
      const kept =
        last.reason?.kind === "kept" && last.reason.before === revisionId
          ? revisionNumber(now, last.id)
          : undefined;
      say?.(
        wordsOf(
          now,
          revisionId,
          (n) => (kept ? word("restoredKept", { n, kept }) : word("restoredNow", { n })),
          kept ? word("restoredResultKept", { kept }) : word("restoredResult"),
        ),
        undefined,
        { report, holds: (later, then) => jsonEqual(later.draft, then.draft) },
      );
    }
    async function restore() {
      const answer = await report.restore(revisionId);
      if (answer.ok) done();
      return answer;
    }
    function again() {
      report.draft.retry();
      const stop = report.subscribe(() => {
        const now = report.get();
        if (now.deciding) return;
        stop();
        if (!now.failure) done();
      });
    }
    return {
      body: (
        <ui.Stack gap={3}>
          <ui.Stack gap={1}>
            {notes.map((note) => (
              <ui.Text key={note.key} text={note} />
            ))}
          </ui.Stack>
          {said}
          {state && revision && (
            <Comparison
              before={state.draft}
              after={revision.report}
              beforeLabel={word("draft")}
              afterLabel={versionLabel(state, revisionId, { resultName })}
            />
          )}
        </ui.Stack>
      ),
      actions: (
        <>
          {onDone && (
            <ui.Button variant="secondary" label={word("cancel")} onPress={() => onDone(false)} />
          )}
          <ui.Button
            variant="primary"
            busy={busy === "restore"}
            disabled={!held && (!!readOnly || !!failure || !revision)}
            label={word(held ? "retryWrite" : "replace")}
            onPress={() => (held ? again() : void ask("restore", restore))}
          />
        </>
      ),
    };
  }
  function RestoreCard(props: RestoreCardProps) {
    const { body, actions } = useRestore(props);
    const { text } = useLabel();
    return (
      <Question label={text(word("restore"))}>
        <ui.Stack gap={2}>
          {body}
          <ui.Inline wrap>{actions}</ui.Inline>
        </ui.Stack>
      </Question>
    );
  }

  /** A number beside its icon. The word is only read out. */
  function Count(p: { icon: "comment" | "edit"; n: number; label: Label; onPress: () => void }) {
    const formatter = useFormatter();
    return (
      <ui.Press kind="control" label={p.label} onPress={p.onPress}>
        <ui.Icon icon={p.icon} size="sm" />
        <ui.Text role="label" text={{ data: formatter.count(p.n) }} />
      </ui.Press>
    );
  }
  function ReportStatus(props: ReportStatusProps) {
    const { report, view, onView, revisionLink, resultName } = props;
    const narrow = useNarrow();
    const touch = useTouch();
    const now = useReport(report);
    const { commands } = useCommands(props);
    const shown = useShown(report);
    const say = useSay();
    const { state } = now;
    const version = state && resolveView(state, view);
    if (!version) return <></>;
    const { saved } = version;
    const copy = version.copy ?? (saved && approvalOf(state, saved.id));
    const { pending, dirty, comments } = documentStatus(state);
    const { failure } = now;
    const writes = !props.readOnly;
    const preview = view.pane === "preview";
    const deck = presentationOf(version.report);
    const reviewing = view.mode === "reviewing";
    const { Button, Inline, Text } = ui;
    const save = () =>
      void report.save().then((answer) => {
        const { state: stored } = report.get();
        say?.(
          answer.ok && stored
            ? word("savedAs", { n: revisionNumber(stored, stored.head) })
            : answer.ok
              ? word("saved")
              : answer.reason,
        );
      });
    const step = (redo: boolean) =>
      void (redo ? report.redo() : report.undo()).then((answer) => {
        // The command stands far from the text, so it answers even where the text says nothing.
        told(say, report, answer, redo);
      });
    /** An entry for a list that stands on the page already leads nowhere. */
    const list = (kind: "history" | "comments" | "changes", item: Partial<Item> = {}): Item[] =>
      now.layer?.kind !== kind && shown.some((part) => part.kind === kind)
        ? []
        : [{ id: kind, label: word(kind), run: () => report.openLayer({ kind }), ...item }];
    // The button that leads back stands in the header.
    const show: Item[] = preview
      ? []
      : [
          {
            id: "preview",
            section: "share",
            label: word("preview"),
            run: () => onView({ ...view, pane: "preview" }),
          },
        ];
    if (Export) {
      const editing = !saved && shown.some((part) => part.kind === "cell-editor");
      show.push({
        id: "export",
        section: "share",
        label: word("export"),
        ...(editing && { disabled: true, hint: word("finishCell") }),
        run: () => report.openLayer({ kind: "export" }),
      });
    }
    const base = draftRevision(state);
    const unsaved = !saved && dirty && writes;
    const link = base && revisionLink?.(state.id, base.id);
    const approved = !!base && state.approved.some((c) => c.revisionId === base.id);
    const comparable = savedRevisions(state).length > (dirty ? 0 : 1);
    // A narrow header has room for its title, its state and one number. The menu has the rest.
    const waiting = !saved && !preview && writes && pending > 0;
    const noted =
      !saved && !preview && comments > 0 && !(narrow && waiting) ? list("comments") : [];
    /** The entries of a saved version. The preview stands ahead of the other ways to pass it on. */
    function ofSaved(revision: Revision): Item[] {
      const all = commands(revision, copy?.id);
      const at = all.findIndex(({ section }) => section === "share");
      return at < 0 ? [...all, ...show] : [...all.slice(0, at), ...show, ...all.slice(at)];
    }
    // The same entries in the same order. The first one changes nothing, so a quick Enter is safe. What does not
    // apply right now is off, and what a reader can never do is left out.
    const items: Item[] = saved
      ? [...list("history", { section: "versions" }), ...ofSaved(saved)]
      : [
          ...list("history", { section: "versions" }),
          ...(writes || comparable
            ? [
                {
                  id: "compare-versions",
                  section: "versions",
                  label: word("compare"),
                  disabled: !comparable,
                  run: () =>
                    report.openLayer({ kind: "compare", from: comparisonStart(state), to: null }),
                },
              ]
            : []),
          ...(unsaved && (narrow || preview)
            ? [
                {
                  id: "save",
                  section: "versions",
                  label: word("save"),
                  disabled: !!failure,
                  run: save,
                },
              ]
            : []),
          ...(deck || noted.length || !(writes || state.comments.length)
            ? []
            : list("comments", {
                section: "lists",
                ...(comments > 0 && { label: word("commentCount", { n: comments }) }),
              })),
          ...list("changes", { section: "lists" }),
          ...(writes && !deck
            ? [
                {
                  id: "mode",
                  section: "lists",
                  label: word("switchReviewing"),
                  checked: reviewing,
                  disabled: !!failure || preview,
                  run: () =>
                    onView({ ...view, mode: reviewing ? "editing" : "reviewing", focus: "editor" }),
                },
              ]
            : []),
          ...show,
          ...(revisionLink && (writes || link)
            ? [
                {
                  id: "copy-link",
                  section: "share",
                  label: uiWord("copyLink"),
                  ...(link ? { copy: link } : { disabled: true, hint: word("saveFirst") }),
                },
              ]
            : []),
          ...(writes
            ? [
                {
                  id: "approve",
                  section: "share",
                  label: word("approve"),
                  disabled: !!failure || approved,
                  run: () => report.openLayer({ kind: "approve", revisionId: null }),
                },
                {
                  id: "undo",
                  section: "steps",
                  label: uiWord("undo"),
                  shortcut: "Mod+Z",
                  disabled: !now.canUndo || preview,
                  run: () => step(false),
                },
                {
                  id: "redo",
                  section: "steps",
                  label: uiWord("redo"),
                  shortcut: "Mod+Shift+Z",
                  disabled: !now.canRedo || preview,
                  run: () => step(true),
                },
              ]
            : []),
        ];
    const suggestions = {
      label: word("suggestionCount", { n: pending }),
      onPress: () => void report.open(),
    };
    const main = preview ? (
      <Button key="back" label={word("back")} onPress={() => onView({ ...view, pane: "report" })} />
    ) : saved ? (
      <Button
        key="draft"
        label={word(narrow ? "draft" : "openDraft")}
        onPress={() => {
          report.openLayer(null);
          // Whoever opens the draft goes on in its text. On a phone that would bring up the keyboard.
          onView({ ...viewOf(view), ...(!touch && writes && { focus: "editor" }) });
        }}
      />
    ) : unsaved && !narrow ? (
      <Button
        key="save"
        variant="primary"
        label={word("save")}
        disabled={!!failure}
        onPress={save}
      />
    ) : undefined;
    const lost = !!failure && now.pending;
    // Then the assistant leaves the text alone, which is worth knowing before one asks it.
    const suggestOnly = !saved && writes && state.suggestOnly;
    return (
      <>
        {/* A narrow header has no room for both when one of them is long, and never cuts one short. */}
        {!(narrow && lost) && (
          <ui.Tag
            label={
              suggestOnly
                ? word("suggestOnly")
                : versionLabel(state, saved?.id, { approvedId: copy?.id, resultName })
            }
            tone={
              copy && copy === state.approved.at(-1)
                ? "success"
                : saved || suggestOnly
                  ? "info"
                  : "neutral"
            }
          />
        )}
        {!saved && (lost || !narrow || !(preview || suggestOnly)) && (
          <Text
            role="footnote"
            text={word(lost ? "notSaved" : !writes ? "readOnly" : now.pending ? "saving" : "saved")}
          />
        )}
        <ui.Menu
          surface="report"
          layout="inline"
          label={word(
            deck
              ? "presentationActions"
              : workbookTable(version.report)
                ? "workbookActions"
                : "more",
          )}
          items={items}
        >
          <Inline gap={2}>
            {noted.map(({ id }) => (
              <Count
                key={id}
                icon="comment"
                n={comments}
                label={word("commentCount", { n: comments })}
                onPress={() => report.openLayer({ kind: "comments" })}
              />
            ))}
            {waiting &&
              (narrow ? (
                <Count icon="edit" n={pending} {...suggestions} />
              ) : (
                <Button variant="secondary" {...suggestions} />
              ))}
            {main}
          </Inline>
        </ui.Menu>
      </>
    );
  }

  function ReportLayers({ shows, ...props }: ReportLayersProps) {
    const { report } = props;
    const { layer } = useReport(report);
    useWay(report, props.view, props.onView);
    const mine = useRef(shows);
    mine.current = shows;
    const isMine = (kind: ReportLayer["kind"]) => mine.current?.includes(kind) ?? true;
    // What was open here must not open again with the next place that shows this report.
    useLayoutEffect(
      () => () => {
        const { layer: open } = report.get();
        if (open && isMine(open.kind)) closeLayer(report, open);
      },
      [report],
    );
    if (!layer || !isMine(layer.kind)) return <></>;
    if (layer.kind === "export") return Export ? <Export {...props} /> : <></>;
    if (layer.kind === "restore")
      return <RestoreSheet key={layer.revisionId} {...props} revisionId={layer.revisionId} />;
    if (layer.kind === "approve") return <ApproveSheet {...props} revisionId={layer.revisionId} />;
    return <LayerSheet {...props} layer={layer} />;
  }
  function ApproveSheet(props: VersionProps & { revisionId: string | null }) {
    const { report, view, onView, readOnly, revisionId, revisionLink } = props;
    const { state, failure, changes: listed } = useReport(report);
    const review = useReview(report);
    const { said, busy, ask } = useAnswer(report, "approve");
    const say = useSay();
    const close = () => report.openLayer(null);
    if (!state) return <></>;
    async function approve() {
      const answer = await report.approve(revisionId);
      const { state: stored } = report.get();
      const copy = stored?.approved.at(-1);
      if (!answer.ok || !stored || !copy) return answer;
      close();
      onView(viewOf(view, copy.revisionId, copy.id));
      say?.(word("approvedNow", { n: revisionNumber(stored, copy.revisionId) }));
      return answer;
    }
    const draft = resolveVersion(state, null);
    const saved = revisionId === null ? undefined : resolveVersion(state, revisionId)?.saved;
    // A saved version keeps the open question it was saved with. In the draft it can be answered. The result of a task
    // is approved by way of the draft too.
    const result = !!saved && isResult(saved);
    const stuck = !!saved?.conflicts.length || result;
    const open = draft && !stuck ? claimsOf(state, draft, conflicts(state)) : [];
    const show = (question: readonly Claim[]) => {
      close();
      const waits = openChanges(listed).find((c) => question.some(({ ids }) => ids.includes(c.id)));
      void (waits ? report.open(waits.id) : report.show(question.flatMap(({ ranges }) => ranges)));
    };
    const { Stack, Text, Button, Inline } = ui;
    const rows = review.rows(open, state.draft);
    const questions = rows.map(({ key, question, message, done, confirm, undo }) => (
      <Spot key={key}>
        <Stack gap={0}>
          <Text text={message} />
          <Inline gap={4}>
            <Button
              variant="link"
              size="sm"
              label={word("showPlace")}
              onPress={() => show(question)}
            />
            <Button
              variant="link"
              size="sm"
              label={word(done ? "confirmed" : question.length > 1 ? "fitAll" : "fits")}
              busy={busy === key}
              disabled={done || !!readOnly || !!failure}
              onPress={() => void ask(key, confirm)}
            />
            {done && undo && (
              <Button
                variant="link"
                size="sm"
                label={uiWord("undo")}
                busy={busy === "reopen"}
                disabled={!!readOnly || !!failure}
                onPress={() => void ask("reopen", undo)}
              />
            )}
          </Inline>
        </Stack>
      </Spot>
    ));
    return (
      <ui.Sheet
        title={word("approveTitle", { n: numberOf(state, revisionId) })}
        kind="confirm"
        open
        readable
        initialFocus="content"
        onDismiss={close}
        actions={
          <>
            <ui.Button variant="secondary" label={word("cancel")} onPress={close} />
            <ui.Button
              variant="primary"
              label={word(stuck ? "approveDraft" : "approve")}
              busy={busy === "approve"}
              disabled={!!readOnly || !!failure || open.length > 0}
              onPress={() =>
                stuck
                  ? report.openLayer({ kind: "approve", revisionId: null })
                  : void ask("approve", approve)
              }
            />
          </>
        }
      >
        <ui.Stack gap={2}>
          {stuck ? (
            <Text text={word(result ? "approveResult" : "approveDraftInstead")} />
          ) : (
            <>
              {open.length > 0 && (
                <Text
                  text={
                    open.length > 1 ? word("blockedSeveral", { n: open.length }) : word("fitFirst")
                  }
                />
              )}
              {questions}
              {!open.length &&
                approveNotes(state, revisionId, !!revisionLink).map((note) => (
                  <Text key={note.key} text={note} />
                ))}
            </>
          )}
          {said}
        </ui.Stack>
      </ui.Sheet>
    );
  }
  function RestoreSheet(props: VersionProps & { revisionId: string }) {
    const close = () => props.report.openLayer(null);
    const { body, actions } = useRestore({ ...props, onDone: close });
    return (
      <ui.Sheet
        title={word("restore")}
        kind="confirm"
        open
        readable
        initialFocus="content"
        onDismiss={close}
        actions={actions}
      >
        {body}
      </ui.Sheet>
    );
  }
  function LayerSheet({
    layer,
    ...props
  }: VersionProps & { layer: Exclude<ReportLayer, { kind: "restore" | "approve" | "export" }> }) {
    const { report, readOnly, onSource, resultName } = props;
    const part = { report, readOnly: !!readOnly };
    return (
      <ui.Sheet
        title={word(layer.kind)}
        kind="modal"
        // The text stays in view while its changes and comments are looked through.
        placement={layer.kind === "changes" || layer.kind === "comments" ? "side" : "center"}
        open
        // The rows of the history are short, so its check marks would stand far away from them.
        readable={layer.kind !== "history"}
        initialFocus="content"
        onDismiss={() => closeLayer(report, layer)}
      >
        {layer.kind === "compare" ? (
          <VersionComparison
            key={JSON.stringify([layer.from, layer.to])}
            report={report}
            from={layer.from}
            to={layer.to}
            {...(resultName && { resultName })}
          />
        ) : layer.kind === "changes" ? (
          <ChangeList {...part} {...(onSource && { onSource })} />
        ) : layer.kind === "comments" ? (
          <CommentList {...part} />
        ) : (
          <HistoryList {...props} />
        )}
      </ui.Sheet>
    );
  }
  return { ReportStatus, HistoryList, VersionComparison, RestoreCard, ReportLayers };
}
