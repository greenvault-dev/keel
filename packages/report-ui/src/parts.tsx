/* oxlint-disable unicorn/consistent-function-scoping -- the parts draw with the binding's primitives, and the rule does not see a use in a tag name */
import { jsonEqual } from "@keel-kit/base";
import type { Label } from "@keel-kit/copy";
import { useLabel } from "@keel-kit/copy/react";
import {
  type Comment,
  draftRevision,
  editingSuggestion,
  isResult,
  presentationOf,
  type Report,
  type ReportView,
  reconcile,
  revisionNumber,
  savedRevisions,
  type TextRange,
  workbookTable,
} from "@keel-kit/documents";
import {
  type AnchorRef,
  type IconOf,
  type MenuItemProps,
  type UiRegistry,
  uiWord,
} from "@keel-kit/ui-contracts";
import {
  type ReactElement,
  type ReactNode,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { inOrder, placeLabel } from "./change-list.ts";
import {
  type ChangeCardProps,
  type ChangeListProps,
  type changes,
  type More,
  type PartProps,
  type ReportPrimitives,
  type SourceHandler,
  told,
  useReport,
} from "./changes.tsx";
import type { ComparisonProps } from "./comparison.tsx";
import { word } from "./copy.ts";
import type { ReportAdapters, ReportEditorHandle, ReportEditorProps } from "./index.ts";
import { excerpt, resolveView } from "./projection.ts";
import { marksOf, type OpenReport } from "./report.ts";
import { caretOf } from "./resume.ts";
import { takesNote, useShow, useShown, useWay } from "./shown.ts";
import { Script, SmallTitle, Spot, Wide, Written } from "./spot.tsx";
import { wordsOf } from "./versions.ts";

/** The words that a comment is about. A cell that is empty right now goes by its name. */
const wordsAt = (report: Report, range: TextRange): Label =>
  (range.from === range.to && placeLabel(report, range.id)) ||
  word("range", { text: excerpt(report, range) });
export interface ReportTextProps extends PartProps {
  /** Which version is shown and how typing is taken. Without it the text keeps this to itself. */
  view?: ReportView;
  onView?: (view: ReportView) => void;
  /** Show what is open beside its text, or in a sheet on a phone. Turn it off where a `ChangeList` and a
   * `CommentList` stand on the page and show it. Default true. */
  cards?: boolean;
  /** Shown while the report is empty, in place of the usual words. */
  placeholder?: Label;
  onSource?: SourceHandler;
}
export type CommentListProps = PartProps;
export interface ReportProblemProps extends PartProps {
  /** The notice goes away with a retry. Say here where the keyboard goes next. */
  onRetry?: () => void;
}
export interface ReportParts {
  /** The report itself, with everything that waits in it marked. */
  ReportText: (props: ReportTextProps) => ReactElement;
  /** One change: what it does, and the buttons to decide it. */
  ChangeCard: (props: ChangeCardProps) => ReactElement;
  /** Every change. The open one is spelled out, and a decision moves on to the next. */
  ChangeList: (props: ChangeListProps) => ReactElement;
  /** The open comments and, folded, the resolved ones. A new comment is written at the top. */
  CommentList: (props: CommentListProps) => ReactElement;
  /** What could not be loaded or saved, and the choice between two texts that compete. Nothing while all is well. */
  ReportProblem: (props: ReportProblemProps) => ReactElement;
}

const NO_ANCHOR = [() => {}, undefined] as const;
/** Corrections of comments that were left before they were saved, by the ID of the comment. */
const corrections = new WeakMap<OpenReport, Map<string, string>>();
/** What was typed while someone else changed the same text, until the person uses or discards it. */
const unsettled = new WeakMap<OpenReport, { base: Report; input: Report }>();

export function parts<R extends UiRegistry>(
  ui: ReportPrimitives<R>,
  { Editor, ids, onLeave, Workbook, Presentation, CreatePresentation, TextActions }: ReportAdapters,
  Comparison: (props: ComparisonProps) => ReactElement,
  change: ReturnType<typeof changes<R>>,
): ReportParts {
  const useAnchor = ui.useAnchor ?? (() => NO_ANCHOR);
  const useTouch = ui.useTouch ?? (() => false);
  const { useAnswer, useSay, useChange, useSteps, Head } = change;
  const { ChangeCard, ChangeList } = change;

  /** Whoever comes back to the text finds the caret where the selection ended. The first key then replaces
   * nothing. */
  function ReturningEditor({ selection, ...props }: ReportEditorProps) {
    const [first] = useState(() => ({ selection, caret: selection && caretOf(selection) }));
    return (
      <Editor {...props} selection={selection === first.selection ? first.caret : selection} />
    );
  }
  interface WritingProps {
    value: string;
    write: (text: string) => void;
    submit: () => void;
    /** Throws the words away. */
    cancel: () => void;
    label: Label;
    help: Label | undefined;
    said: ReactNode;
    busy: boolean;
    off: boolean;
  }
  /** The field for a comment and its two buttons, the same for a new one and for one that is corrected. */
  const writing = ({
    value,
    write,
    submit,
    cancel,
    label,
    help,
    said,
    busy,
    off,
  }: WritingProps) => ({
    body: (
      <ui.Stack gap={2}>
        <Written>
          <ui.Field
            kind="multiline"
            focusOnMount
            label={word("note")}
            labelHidden
            placeholder={word("note")}
            {...(help && { help })}
            value={value}
            onInput={write}
            onChange={write}
            onSubmit={submit}
          />
        </Written>
        {said}
      </ui.Stack>
    ),
    actions: (
      <ui.Inline>
        <ui.Button size="sm" variant="secondary" label={word("cancel")} onPress={cancel} />
        <ui.Button
          size="sm"
          variant="primary"
          label={label}
          busy={busy}
          disabled={off}
          onPress={submit}
        />
      </ui.Inline>
    ),
  });
  /** A comment with the text it is about, what can be done with it and, while it is corrected, a field. */
  function useComment({ report, id, readOnly = false }: PartProps & { id: string }) {
    const now = useReport(report);
    const { said, busy, held, ask } = useAnswer(report, id);
    const say = useSay();
    const touch = useTouch();
    const kept = corrections.get(report) ?? new Map<string, string>();
    corrections.set(report, kept);
    const [written, set] = useState(kept.get(id));
    const comment = now.state?.comments.find((c) => c.id === id);
    const undo = uiWord("undo");
    const { selection } = now;
    const chosen = !!selection && selection.from < selection.to;
    const attach = () =>
      void ask("attach", () => report.attach(id, selection ?? { id: "", from: 0, to: 0 }));
    const resolve = (resolved: boolean) =>
      void ask("resolve", async () => {
        const answer = await report.resolveComment(id, resolved);
        if (answer.ok && resolved)
          say?.(
            word("commentResolved"),
            { label: undo, run: () => report.resolveComment(id, false) },
            { report, holds: ({ comments }) => comments.some((c) => c.id === id && c.resolved) },
          );
        return answer;
      });
    const remove = () =>
      void ask("delete", async () => {
        const answer = await report.deleteComment(id);
        if (answer.ok && answer.undo)
          say?.(
            word("commentDeleted"),
            { label: undo, run: answer.undo },
            { report, holds: ({ comments }) => comments.every((c) => c.id !== id) },
          );
        return answer;
      });
    const write = (text: string) => {
      kept.set(id, text);
      set(text);
    };
    const drop = () => {
      kept.delete(id);
      set(undefined);
    };
    const correct = () =>
      held
        ? report.draft.retry()
        : void ask("edit", async () => {
            const answer = await report.editComment(id, written ?? "");
            if (answer.ok) drop();
            return answer;
          });
    const button = (key: string, label: Label, run: () => void, off = false) => (
      <ui.Button
        key={key}
        size="sm"
        variant="secondary"
        label={label}
        busy={busy === key}
        disabled={!!now.failure || off}
        onPress={run}
      />
    );
    const editing =
      written === undefined || readOnly
        ? undefined
        : writing({
            value: written,
            write,
            submit: correct,
            cancel: drop,
            label: word(held === "edit" ? "retryWrite" : "saveComment"),
            help: touch ? undefined : word("saveKeys"),
            said,
            busy: busy === "edit",
            off: !written.trim(),
          });
    const section = "change";
    const items: MenuItemProps<IconOf<R>>[] = comment
      ? [
          ...(readOnly
            ? []
            : [
                {
                  section,
                  id: "edit-comment",
                  icon: "edit" as const,
                  label: word("editComment"),
                  run: () => write(kept.get(id) ?? comment.text),
                },
                // Without a place it is what the comment needs most, so it is a button.
                ...(comment.range
                  ? [
                      {
                        section,
                        id: "attach",
                        icon: "attach" as const,
                        label: word("attach"),
                        run: attach,
                        ...(!chosen && { disabled: true, hint: word("attachFirst") }),
                      },
                    ]
                  : []),
              ]),
          {
            section,
            id: "copy-comment",
            icon: "copy" as const,
            copy: comment.text,
            label: word("copyComment"),
          },
          ...(readOnly
            ? []
            : [
                {
                  id: "delete-comment",
                  icon: "delete" as const,
                  section: "delete",
                  danger: true,
                  label: word("deleteComment"),
                  run: remove,
                },
              ]),
        ]
      : [];
    const more: More<R> = { label: word("commentActions"), surface: "comment", items };
    const loose = !!comment && !comment.range && !comment.resolved && !readOnly;
    return {
      comment,
      /** The words it is about. */
      place:
        comment?.range && now.state ? wordsAt(now.state.draft, comment.range) : word("unattached"),
      /** Leaves the field and keeps its words. Nothing while there is none. */
      stop: editing && (() => set(undefined)),
      more: editing ? undefined : more,
      body:
        editing?.body ??
        (comment && (
          <ui.Menu {...more} layout="block" more="none">
            <ui.Stack gap={1}>
              <ui.Text text={{ data: comment.text }} />
              {loose && !chosen && <ui.Text role="footnote" text={word("attachFirst")} />}
              {said}
            </ui.Stack>
          </ui.Menu>
        )),
      actions:
        editing?.actions ??
        (comment && !readOnly && (
          <ui.Inline wrap>
            {loose && button("attach", word("attach"), attach, !chosen)}
            {comment.resolved
              ? button("resolve", word("reopen"), () => resolve(false))
              : button("resolve", word("resolveComment"), () => resolve(true))}
          </ui.Inline>
        )),
    };
  }
  function CommentItem({
    current,
    alone,
    ...props
  }: PartProps & { id: string; current: boolean; alone: boolean }) {
    const { report, id } = props;
    const { comment, place, more, body, actions, stop } = useComment(props);
    if (!comment) return null;
    return (
      <Spot current={current ? id : undefined} onEscape={stop} marked={current && !alone}>
        <ui.Card>
          <Head place={place} more={more} />
          {body}
          {stop || !comment.range ? (
            <ui.Stack align="end">{actions}</ui.Stack>
          ) : (
            <ui.Inline spread>
              <ui.Stack align="start">
                <ui.Button
                  size="sm"
                  variant="link"
                  label={word("showPlace")}
                  onPress={() => void report.show(id)}
                />
              </ui.Stack>
              {actions}
            </ui.Inline>
          )}
        </ui.Card>
      </Spot>
    );
  }
  function CommentList({ report, readOnly = false }: CommentListProps) {
    const { Stack, Text, Card, Inline, Button } = ui;
    const { state, focus, layer } = useReport(report);
    const { me } = useShow(report, "comments");
    const shown = useShown(report);
    const [folded, fold] = useState(true);
    if (!state) return <></>;
    const adding = focus?.kind === "note" && takesNote(shown, layer?.kind === "comments") === me;
    const waiting = state.comments.filter((c) => !c.resolved);
    const placed = waiting.flatMap(({ range, ...c }) => (range ? [{ ...c, range }] : []));
    // What has lost its place needs a look first. The others stand as in the text.
    const open: Comment[] = [...waiting.filter((c) => !c.range), ...inOrder(placed, state.draft)];
    const resolved = state.comments.filter((c) => c.resolved);
    const chosen = focus?.kind === "comment" ? focus.id : undefined;
    const unfolded = !folded || resolved.some((c) => c.id === chosen);
    const item = ({ id }: Comment) => (
      <CommentItem
        key={id}
        report={report}
        id={id}
        readOnly={readOnly}
        current={id === chosen}
        alone={open.length < 2}
      />
    );
    return (
      <Stack gap={2}>
        {adding && !readOnly && (
          <Spot current="note" onEscape={report.close}>
            <Card>
              <NewNote report={report} />
            </Card>
          </Spot>
        )}
        {open.map(item)}
        {!open.length && !adding && (
          <Text
            role="footnote"
            text={word(shown.some((p) => p.kind === "words") ? "pickRange" : "noComments")}
          />
        )}
        {resolved.length > 0 && (
          <Inline>
            <Button
              variant="link"
              size="sm"
              label={unfolded ? word("hideResolved") : word("showResolved", { n: resolved.length })}
              onPress={() => fold(unfolded)}
            />
          </Inline>
        )}
        {unfolded && resolved.map(item)}
      </Stack>
    );
  }
  function NewNote({ report }: PartProps) {
    const { place, body, actions } = useNote({ report });
    return (
      <ui.Stack gap={2}>
        <Head place={place} />
        {body}
        <ui.Stack align="end">{actions}</ui.Stack>
      </ui.Stack>
    );
  }
  function useNote({ report }: PartProps) {
    const now = useReport(report);
    const { said, busy, held, ask } = useAnswer(report, "note");
    const touch = useTouch();
    const { focus } = now;
    const range = focus?.kind === "note" ? focus.range : null;
    return {
      title: word("note"),
      place: range && now.state ? wordsAt(now.state.draft, range) : word("unattached"),
      ...writing({
        value: now.note,
        write: report.writeNote,
        submit: () => (held ? report.draft.retry() : void ask("add", report.addNote)),
        cancel() {
          report.writeNote("");
          report.close();
        },
        label: word(held ? "retryWrite" : "add"),
        help: touch ? undefined : word("submitKeys"),
        said,
        busy: busy === "add",
        off: !held && (!now.note.trim() || !!now.failure),
      }),
    };
  }

  interface FrameProps {
    /** Names the card or the sheet. */
    title: Label;
    /** What it is about, or where this one stands among others: "1 of 3". */
    place: Label;
    /** The card shows its title. */
    titled?: boolean;
    steps?: ReactNode;
    more?: More<R> | undefined;
    body: ReactNode;
    actions: ReactNode;
  }
  /** What is open, beside its text or in a sheet. */
  function Beside(
    props: PartProps & {
      onSource?: SourceHandler;
      anchor: AnchorRef | undefined;
      /** Somebody writes in the text, so the keys stay there. */
      quiet: boolean;
    },
  ) {
    const { report, anchor, quiet } = props;
    const { focus } = useReport(report);
    if (!focus) return null;
    const { Stack, Popover, Sheet, Text } = ui;
    const note = focus.kind === "note";
    const frame = ({ title, place, titled, steps, more, body, actions }: FrameProps) =>
      anchor ? (
        <Popover
          label={title}
          open
          anchor={anchor}
          align="start"
          initialFocus={quiet ? "none" : "first"}
          onDismiss={report.close}
        >
          <Wide
            // A comment that is being written has Cancel.
            head={
              <Head
                place={place}
                steps={steps}
                more={more}
                onClose={note ? undefined : report.close}
              />
            }
            actions={actions && <Stack align="end">{actions}</Stack>}
          >
            <Stack gap={2}>
              {titled && (
                <SmallTitle>
                  <Text role="headline" text={title} />
                </SmallTitle>
              )}
              {body}
            </Stack>
          </Wide>
        </Popover>
      ) : (
        <Sheet
          kind="modal"
          title={title}
          open
          readable
          initialFocus={note ? "first" : "content"}
          actions={actions}
          onDismiss={report.close}
        >
          <Stack gap={2}>
            <Head place={place} steps={steps} more={more} />
            {body}
          </Stack>
        </Sheet>
      );
    if (focus.kind === "change") return <OpenChange {...props} id={focus.id} frame={frame} />;
    if (focus.kind === "comment") return <OpenComment {...props} id={focus.id} frame={frame} />;
    return <OpenNote {...props} frame={frame} />;
  }
  type Framed = PartProps & { frame: (props: FrameProps) => ReactElement };
  function OpenChange(props: Framed & { id: string; onSource?: SourceHandler }) {
    const { report, id, frame } = props;
    return frame({ ...useChange(props), ...useSteps(report, id), titled: true });
  }
  function OpenComment(props: Framed & { id: string }) {
    const { place, more, body, actions } = useComment(props);
    return props.frame({ title: word("markComment"), place, more, body, actions });
  }
  function OpenNote(props: Framed) {
    return props.frame(useNote(props));
  }

  function ReportText(props: ReportTextProps) {
    const { state } = useReport(props.report);
    const [local, setLocal] = useState<ReportView>({ pane: "report", mode: "editing" });
    const view = props.view ?? local;
    const version = state && resolveView(state, view);
    if (version && (workbookTable(version.report) || presentationOf(version.report))) {
      const Surface = workbookTable(version.report) ? Workbook : Presentation;
      if (!Surface) return <ui.Text text={word("unavailable")} />;
      return (
        <Surface
          {...props}
          view={view}
          onView={props.onView ?? setLocal}
          ids={ids}
          ChangeCard={ChangeCard}
          Menu={ui.Menu}
        />
      );
    }
    const exact = version?.saved ?? (state && draftRevision(state));
    const source = exact ?? (state && savedRevisions(state).at(-1));
    return (
      <>
        {TextActions && <TextActions {...props} />}
        {CreatePresentation &&
          state &&
          source &&
          savedRevisions(state).some((r) => r.id === source.id) &&
          !props.readOnly &&
          view.pane !== "preview" && (
            <ui.Inline gap={2} wrap>
              <CreatePresentation documentId={state.id} revisionId={source.id} />
              {!exact && (
                <ui.Text text={word("fromSaved", { n: revisionNumber(state, source.id) })} />
              )}
            </ui.Inline>
          )}
        <RichText {...props} />
      </>
    );
  }

  function RichText({
    report,
    view: given,
    onView,
    readOnly = false,
    cards = true,
    placeholder = word("writeHere"),
    onSource,
  }: ReportTextProps) {
    const now = useReport(report);
    const { text } = useLabel();
    const [kept, keep] = useState<ReportView>({ pane: "report", mode: "editing" });
    const view = given ?? kept;
    const place = onView ?? keep;
    // Whoever cannot write suggests nothing. The mode comes back with the right to write.
    const mode = readOnly ? "editing" : view.mode;
    const [held, hold] = useState(() => unsettled.get(report));
    function preserve(input?: Report) {
      const next = input && state && { base: state.draft, input };
      if (next) unsettled.set(report, next);
      else unsettled.delete(report);
      hold(next);
    }
    const [row, selectRow] = useState<{ description: string; remove: () => void }>();
    const [handle, connect] = useState<ReportEditorHandle | null>(null);
    const [anchorTo, anchor] = useAnchor();
    const [beside, stand] = useState(false);
    // The text and something beside it fit on this screen. A phone has room for one of them.
    const roomy = useRef(false);
    const { state, target, focus } = now;
    const layer = now.layer?.kind;
    const turn = useShow(report, cards ? "cards" : undefined);
    const shown = useShown(report);
    const say = useSay();
    const version = state && resolveView(state, { ...view, mode });
    const draft = !view.revisionId;
    const reviewing = mode === "reviewing";
    const editing = draft && !reviewing;
    useWay(report, view, place);
    useShow(report, editing && !readOnly ? "words" : undefined);
    useLayoutEffect(() => {
      const first = target?.[0];
      if (!handle || !first || !draft) return;
      handle.reveal(first);
      // Undo and Redo put the caret there too, if the keys go to the text. The text has just reported where its
      // caret was before, so this takes the place that came with the target.
      if (now.selection) handle.select(now.selection);
      report.arrived();
      if (layer === "comments" && !roomy.current) report.openLayer(null);
    }, [handle, target, draft, report]);
    // Something was opened or shown that a saved version does not have. What was open before does not hinder it.
    const already = useRef(focus);
    useLayoutEffect(() => {
      const fresh = focus !== already.current;
      already.current = focus;
      if (draft || !(target || (focus && fresh))) return;
      const { revisionId: _, approvedId: _copy, ...rest } = view;
      place({ ...rest, pane: "report" });
    }, [target, focus]);
    const inWords = useRef(false);
    const typed = useRef<string | undefined>(undefined);
    function finishTyping(next?: string) {
      const id = typed.current;
      if (id === undefined || id === next) return;
      typed.current = undefined;
      onLeave?.(report.draft, id);
    }
    // What was opened from a button or a row gives the keyboard back to it, and the text does not take it.
    const [elsewhere, leaveWords] = useState(false);
    const [opened, open] = useState(!!focus);
    // A press on marked words puts the caret there. The card beside them must not take the keys.
    const [quiet, hush] = useState(false);
    if (opened !== !!focus) {
      open(!!focus);
      if (focus) {
        const note = focus.kind === "note";
        leaveWords(!note && !inWords.current);
        hush(!note && inWords.current);
      }
    }
    // A new place for the caret is meant for the text, also after a card was opened from elsewhere.
    const [sought, seek] = useState(view.selection);
    if (sought !== view.selection) {
      seek(view.selection);
      leaveWords(false);
    }
    useLayoutEffect(() => {
      // Whoever writes over the words that a card is about is done with it.
      if (focus && quiet && roomy.current && inWords.current && !marksOf(report, mode).length)
        report.close();
    }, [now]);
    /** The keys go to the text again. They must not replace the words that were chosen before. */
    function takeKeys() {
      // Where it was before in the text as it reads now.
      const last = now.selection ?? view.selection;
      const selection = last && caretOf(last);
      place({ ...view, focus: "editor", ...(selection && { selection }) });
      // The text may have the focus already. It then takes no selection from its view.
      if (selection) handle?.select(selection);
    }
    const before = useRef(opened);
    useLayoutEffect(() => {
      const { selection } = view;
      const chosen = !!selection && selection.from < selection.to;
      const back = before.current && !opened && !elsewhere && !inWords.current;
      if (back && chosen && view.focus === "editor") takeKeys();
      before.current = opened;
    }, [opened]);
    /** What is opened from here shows its card here. */
    const here =
      <A extends unknown[]>(run: (...args: A) => void) =>
      (...args: A) => {
        turn.use();
        run(...args);
      };
    const marked = useMemo(
      () => report.marks(mode).map((m) => (m.onPress ? { ...m, onPress: here(m.onPress) } : m)),
      [report, now, mode, turn.me],
    );
    // An open list shows what is open. Another layer covers the text.
    const covered = focus?.kind === "change" ? layer === "changes" : layer === "comments";
    const listed = layer === "changes" || layer === "comments";
    const mine =
      !!turn.me &&
      shown.findLast((part) => part.kind === "cards") === turn.me &&
      !covered &&
      (!layer || listed);
    /** The saved version that said it cannot be changed. */
    const hinted = useRef<string>(undefined);
    /** Takes away what it said, which is true of that version only. */
    const unsay = useRef<() => void>(undefined);
    useLayoutEffect(() => () => unsay.current?.(), [view.revisionId]);
    // With the last decision the card goes away, and the keys go to the text.
    const deciding = useRef<string>(undefined);
    useLayoutEffect(() => {
      const left = deciding.current;
      const at = focus?.kind === "change" && now.changes.find((c) => c.id === focus.id);
      deciding.current = mine && at && at.status === "open" ? at.id : undefined;
      if (!left || focus || readOnly) return;
      if (!now.changes.some((c) => c.id === left && c.status !== "open")) return;
      leaveWords(false);
      takeKeys();
    }, [focus, mine]);
    const step = (redo: boolean) => async () => {
      const answer = await (redo ? report.redo() : report.undo());
      return told(say, report, answer, redo);
    };
    const history = {
      undo: draft && now.canUndo && !readOnly ? step(false) : null,
      redo: draft && now.canRedo && !readOnly ? step(true) : null,
    };
    if (!state) return <ui.Text text={word(now.failure ? "unavailable" : "loading")} />;
    if (!version) return <ui.Text text={word("missing")} />;
    const { saved, projection } = version;
    const manual = editingSuggestion(state);
    const stale = projection === null;
    const local = draft && held && reconcile(held.base, held.input, state.draft).report;
    const marks = draft ? marksOf(report, mode) : [];
    const title = text(word("suggest"));
    /** Typing into a saved version says once how to change the text. */
    const refused =
      saved && !readOnly
        ? () => {
            if (hinted.current === saved.id) return;
            hinted.current = saved.id;
            unsay.current = say?.(
              wordsOf(state, saved.id, (n) => word("savedHint", { n }), word("resultSavedHint")),
              {
                label: word("openDraft"),
                run() {
                  place({ pane: "report", mode: view.mode, focus: "editor" });
                  return Promise.resolve({ ok: true });
                },
              },
            );
          }
        : undefined;
    function select(selection: TextRange) {
      finishTyping(selection.id);
      report.select(selection);
      if (view.focus !== "editor" || !jsonEqual(view.selection, selection))
        place({ ...view, selection, focus: "editor" });
    }
    return (
      <ui.Stack gap={3}>
        {draft && reviewing && (
          <ui.Notice
            placement="page"
            message={word(stale ? "stale" : "reviewHint")}
            {...(stale &&
              manual && {
                other: { label: word("showPlace"), onPress: () => void report.open(manual.id) },
              })}
            action={{
              label: word("switchEditing"),
              onPress: () => place({ ...view, mode: "editing", focus: "editor" }),
            }}
          />
        )}
        {saved && isResult(saved) && <ui.Text role="footnote" text={word("resultHint")} />}
        <Script
          onWords={(inside) => {
            inWords.current = inside;
            if (inside) leaveWords(false);
            else finishTyping();
          }}
          onRefused={refused}
        >
          <ReturningEditor
            Menu={ui.Menu}
            history={history}
            placeholder={placeholder}
            ref={connect}
            value={(draft && now.rejectedInput) || version.report}
            readOnly={!!saved || readOnly || (stale && !now.rejectedInput) || !!local}
            label={word("report")}
            nextId={() => ids.next()}
            selection={view.selection}
            focus={view.focus === "editor" && !readOnly && !focus && !elsewhere && !row}
            onSelection={select}
            onRemoveRow={(description, remove) => selectRow({ description, remove })}
            {...(draft && { marks: marked })}
            {...(anchor && {
              beside: {
                marks,
                ref(box) {
                  anchorTo(box);
                  roomy.current = !!box;
                  stand(!!box);
                },
              },
            })}
            {...(editing &&
              !readOnly && {
                ...(takesNote(shown, layer === "comments") && { onComment: here(report.note) }),
                onSuggest: (range: TextRange) =>
                  place({ ...view, mode: "reviewing", selection: range, focus: "editor" }),
              })}
            anchors={saved ? [] : (projection?.comments ?? state.comments)}
            onConflict={preserve}
            onChange={(updated, mappings) => {
              if (editing) typed.current = report.get().selection?.id ?? view.selection?.id;
              void report.draft.command(
                reviewing
                  ? {
                      kind: "suggest",
                      id: manual?.id ?? ids.next(),
                      title,
                      report: updated,
                      mappings,
                    }
                  : { kind: "edit", report: updated, mappings },
              );
            }}
          />
        </Script>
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
              disabled={readOnly || !!now.failure || !!manual}
              onPress={() =>
                void report.draft
                  .command({ kind: "suggest", id: ids.next(), title, report: local })
                  .then((ok) => {
                    if (ok) preserve();
                  })
              }
            />
            <ui.Button label={word("discard")} onPress={() => preserve()} />
          </ui.Card>
        )}
        {mine && draft && (
          <Beside
            report={report}
            readOnly={readOnly}
            anchor={beside && marks.length > 0 ? anchor : undefined}
            quiet={quiet}
            {...(onSource && { onSource })}
          />
        )}
        {row && (
          <ui.Sheet
            kind="confirm"
            title={word("removeRow")}
            open
            initialFocus="content"
            onDismiss={() => selectRow(undefined)}
            actions={
              <>
                <ui.Button label={word("cancel")} onPress={() => selectRow(undefined)} />
                <ui.Button
                  variant="danger"
                  label={word("removeRow")}
                  onPress={() => {
                    row.remove();
                    selectRow(undefined);
                  }}
                />
              </>
            }
          >
            <ui.Text text={row.description ? { data: row.description } : word("empty")} />
          </ui.Sheet>
        )}
      </ui.Stack>
    );
  }
  function ReportProblem({ report, readOnly = false, onRetry }: ReportProblemProps) {
    const { state, failure, pending, remote, local } = useReport(report);
    const { text } = useLabel();
    const [comparing, compare] = useState(false);
    const { draft } = report;
    if (!failure) return <></>;
    const unsaved = failure === "offline" && pending;
    const [title, message] =
      failure === "conflict"
        ? [word("competing"), word("competingHint")]
        : unsaved
          ? [word("offline"), word("offlineHint")]
          : [
              undefined,
              word(failure === "offline" ? (state ? "refreshError" : "loadError") : failure),
            ];
    const look = { label: word("chooseText"), onPress: () => compare(true) };
    const choose = (which: "local" | "remote") => {
      compare(false);
      draft.choose(which, text(word("suggest")));
    };
    return (
      <>
        <ui.Notice
          placement="page"
          tone={failure === "offline" && !unsaved ? "warning" : "danger"}
          {...(title && { title })}
          message={message}
          {...(remote && failure !== "conflict" && { other: look })}
          action={
            remote && failure === "conflict"
              ? look
              : {
                  label: word("retryWrite"),
                  onPress() {
                    onRetry?.();
                    draft.retry();
                  },
                }
          }
        />
        {remote && comparing && (
          <ui.Sheet
            kind="modal"
            title={word("whichText")}
            open
            readable
            initialFocus="content"
            onDismiss={() => compare(false)}
            actions={
              <>
                <ui.Button
                  variant="danger"
                  label={word("abandon")}
                  onPress={() => choose("remote")}
                />
                {local && (
                  <ui.Button
                    disabled={readOnly}
                    label={word("keep")}
                    onPress={() => choose("local")}
                  />
                )}
              </>
            }
          >
            {local && (
              <Comparison
                before={remote.draft}
                after={local}
                beforeLabel={word("remote")}
                afterLabel={word("mine")}
              />
            )}
          </ui.Sheet>
        )}
      </>
    );
  }
  return { ReportText, ChangeCard, ChangeList, CommentList, ReportProblem };
}
