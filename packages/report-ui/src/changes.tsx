/* oxlint-disable unicorn/consistent-function-scoping -- the parts draw with the binding's primitives, and the rule does not see a use in a tag name */
import type { Label } from "@keel-kit/copy";
import { useFormatter, useLabel } from "@keel-kit/copy/react";
import { type DocumentState, findGroup, type Origin, type ReportView } from "@keel-kit/documents";
import {
  type AnchorRef,
  type MenuProps,
  type NoticeProps,
  type PrimitiveComponents,
  type UiRegistry,
  uiWord,
} from "@keel-kit/ui-contracts";
import { type ReactElement, type ReactNode, useRef, useState, useSyncExternalStore } from "react";
import { openChanges, type ReportChange, type ReportEdit, wentIn } from "./change-list.ts";
import { word } from "./copy.ts";
import type { OpenReport, ReportAnswer, ReportNow } from "./report.ts";
import { useShow } from "./shown.ts";
import { SmallTitle, Spot, ToEdge, Words } from "./spot.tsx";

/** What the parts need from a renderer. With `useAnchor` a card can stand beside the text. With `useNotices` a short
 * message says what an action did, where that is not plain to see. A `show` that returns a function lets the message
 * leave once it is not true any more. With `useNarrow` the state of a report takes less room in a bar that has two
 * lines. With `useTouch` nothing speaks of keys where a finger points. */
export type ReportPrimitives<R extends UiRegistry> = PrimitiveComponents<R, ReactNode> & {
  useAnchor?(this: void): readonly [(el: HTMLElement | null) => void, AnchorRef];
  useNotices?(this: void): {
    show(notice: Omit<NoticeProps<UiRegistry>, "placement">): void | (() => void);
  };
  useNarrow?(this: void): boolean;
  useTouch?(this: void): boolean;
};
export type SourceHandler = (origin: Origin, revisionId?: string) => void;
/** What the task is called whose turn this was. */
export type ResultName = (this: void, origin: Origin) => string | undefined;
export interface PartProps {
  report: OpenReport;
  readOnly?: boolean;
}
/** A part that shows a version. The app holds which one, so that a route or another part can change it. */
export interface VersionProps extends PartProps {
  view: ReportView;
  onView: (view: ReportView) => void;
  onSource?: SourceHandler;
  /** The address of a revision or of an approved copy. With it, the menus can copy a link. */
  revisionLink?: (documentId: string, revisionId: string, approvedId?: string) => string;
  /** The name of the task whose result a revision holds. With it the history says "Result of" that task. */
  resultName?: ResultName;
}
export interface ChangeCardProps extends PartProps {
  id: string;
  onSource?: SourceHandler;
}
export interface ChangeListProps extends PartProps {
  onSource?: SourceHandler;
}
/** Follow an open report from a component of your own. */
export const useReport = (report: OpenReport): ReportNow =>
  useSyncExternalStore(report.subscribe, report.get, report.get);

/** A menu for what is rarely needed. */
export type More<R extends UiRegistry> = Pick<
  MenuProps<R, ReactNode>,
  "label" | "items" | "surface"
>;
/** What a part shows of something open, for whatever holds it. */
interface Open<R extends UiRegistry> {
  title: Label;
  body: ReactNode;
  actions: ReactNode;
  more?: More<R> | undefined;
}
/** What a message is about. The message leaves as soon as that is not so any more. */
export interface Still {
  report: OpenReport;
  holds: (now: DocumentState, then: DocumentState) => boolean;
}
/** Says something in a short message over the app, with a way back. What follows from it stands behind it. Call what it
 * returns to take the message away. */
export type Say = (
  message: Label | readonly [title: Label, message: Label],
  back?: {
    label: Label;
    run: () => Promise<ReportAnswer>;
    done?: (answer: ReportAnswer) => void;
  },
  still?: Still,
) => () => void;
/** Up to this length two values fit one line, as "170 → 125". */
const SHORT = 24;
/** A second press this soon was meant for what the button said before. */
const TWICE_MS = 500;
/** From here on a button shows that its answer is on the way. */
const SLOW_MS = 200;
const decidedAt = new WeakMap<OpenReport, number>();

/** An action of a part: the button that started it and what came of it. */
export interface Asking {
  /** Why it was not possible, until the next try or until the part is about something else. */
  said: ReactNode;
  /** The button whose answer is on the way. */
  busy: string | undefined;
  /** The button whose decision could not be sent. It retries in the same place, so the keyboard stays there. */
  held: string | undefined;
  ask: (button: string, action: () => Promise<ReportAnswer>) => Promise<boolean>;
}

const STATUS_WORDS = {
  open: "pending",
  accepted: "accepted",
  edited: "edited",
  rejected: "rejected",
  undone: "undone",
} as const satisfies Record<ReportChange["status"], string>;
/** What became of a change, in one word. */
const stateOf = (change: ReportChange) =>
  word(wentIn(change) && !change.present ? "changedSince" : STATUS_WORDS[change.status]);
interface HeadProps<R extends UiRegistry> {
  place: Label;
  steps?: ReactNode;
  more?: More<R> | undefined;
  onClose?: (() => void) | undefined;
}
interface LineProps {
  title: Label;
  about?: Label | undefined;
  end?: ReactNode;
  onPress: () => void;
}
const NO_NOTICES = () => undefined;
/** Says what Undo or Redo did and offers the opposite. The answer is the sentence, where nothing showed it. */
export function told(
  say: Say | undefined,
  report: OpenReport,
  answer: ReportAnswer,
  redo: boolean,
): Label | undefined {
  const words = answer.ok ? answer.said : answer.reason;
  const lost = answer.ok && answer.detached?.length;
  if (!words || !say) return words;
  say(
    lost ? [words, word("newsLoose", { n: lost })] : words,
    answer.ok && answer.undo
      ? {
          label: uiWord(redo ? "undo" : "redo"),
          run: answer.undo,
          done: (back) => void told(say, report, back, !redo),
        }
      : undefined,
    // It speaks about the latest step, and offers to turn that one back.
    { report, holds: (now, then) => now.generation === then.generation },
  );
  return undefined;
}
export function changes<R extends UiRegistry>(
  ui: ReportPrimitives<R>,
): {
  useAnswer: (report: OpenReport, about: string) => Asking;
  /** Nothing where the renderer shows no messages. */
  useSay: () => Say | undefined;
  /** One entry of a list. The words stand on two lines, and what marks it at the end. */
  Line: (props: LineProps) => ReactElement;
  useChange: (props: ChangeCardProps) => Open<R>;
  /** Buttons to the open suggestion before and behind this one. Null when it stands alone. */
  useSteps: (report: OpenReport, id: string) => { place: Label; steps: ReactNode };
  /** The first line of a card: what it is about or where it stands among others, and at the end what leads away. */
  Head: (props: HeadProps<R>) => ReactElement;
  /** The heading of a group in a list. */
  Heading: (props: { label: Label; count: number }) => ReactElement;
  ChangeCard: (props: ChangeCardProps) => ReactElement;
  ChangeList: (props: ChangeListProps) => ReactElement;
} {
  function useAnswer(report: OpenReport, about: string): Asking {
    const { Notice } = ui;
    const { failure, remote, deciding } = useReport(report);
    const [refused, refuse] = useState<{
      about: string;
      button: string;
      reason: Label;
      /** It waits for a retry. */
      waits: boolean;
    }>();
    const [slow, wait] = useState<string>();
    const asked = useRef(false);
    const now = refused?.about === about ? refused : undefined;
    return {
      said: now && (!now.waits || failure) && (
        <Notice placement="inline" tone="warning" message={now.reason} />
      ),
      busy: slow ?? (now?.waits && deciding ? now.button : undefined),
      held: now?.waits && failure && !remote ? now.button : undefined,
      async ask(button, action) {
        if (asked.current) return false;
        asked.current = true;
        refuse(undefined);
        const timer = setTimeout(wait, SLOW_MS, button);
        const answer = await action();
        clearTimeout(timer);
        asked.current = false;
        wait(undefined);
        if (!answer.ok)
          refuse({ about, button, reason: answer.reason, waits: !!report.get().failure });
        return answer.ok;
      },
    };
  }

  const useNotices = ui.useNotices ?? NO_NOTICES;
  function useSay(): Say | undefined {
    const notices = useNotices();
    const { text } = useLabel();
    if (!notices) return undefined;
    const say: Say = (message, back, still) => {
      let stop = () => {};
      const leave = notices.show({
        // Neither part has to end in a full stop, so the second one starts a line.
        ...("length" in message
          ? { title: message[0], message: { data: "\n" + text(message[1]) } }
          : { message }),
        ...(back && {
          action: {
            label: back.label,
            onPress() {
              stop();
              void back.run().then((answer) => {
                if (answer.ok) back.done?.(answer);
                else say(answer.reason);
              });
            },
          },
        }),
        onDismiss: () => stop(),
      });
      const gone = () => {
        stop();
        if (typeof leave === "function") leave();
      };
      const then = still?.report.get().state;
      if (then)
        stop = still.report.subscribe(() => {
          const { state } = still.report.get();
          if (state && !still.holds(state, then)) gone();
        });
      return gone;
    };
    return say;
  }
  function Line({ title, about, end, onPress }: LineProps) {
    const { Press, Inline, Stack, Text } = ui;
    return (
      <Press kind="row" onPress={onPress}>
        <Words>
          <Inline spread>
            <Stack gap={0}>
              <Text role="callout" text={title} />
              {about && <Text role="footnote" text={about} />}
            </Stack>
            {end}
          </Inline>
        </Words>
      </Press>
    );
  }

  /** What happens in each place. Short values stand in one line with the name of their place. */
  function Edits({ edits }: { edits: readonly ReportEdit[] }) {
    const { Text, Stack, KeyValue } = ui;
    const parts: ReactNode[] = [];
    let short: { key: Label; value: Label }[] = [];
    const flush = () => {
      if (short.length) parts.push(<KeyValue key={parts.length} items={short} />);
      short = [];
    };
    for (const { place, before, after, already } of edits) {
      if (before === after) {
        // A paragraph that comes or goes without words has no formatting to speak of.
        const value = word(already ? "already" : before ? "format" : "empty");
        short.push({ key: place, value });
        continue;
      }
      if (Math.max(before.length, after.length) <= SHORT) {
        const value =
          before && after
            ? word("swap", { before, after })
            : word(before ? "removedText" : "addedText", { text: before || after });
        short.push({ key: place, value });
        continue;
      }
      flush();
      const only = before ? word("removed") : word("added");
      parts.push(
        <Stack key={parts.length} gap={1}>
          <Text role="footnote" text={place} />
          {before && <Text role="caption" text={after ? word("was") : only} />}
          {before && <Text role="callout" text={{ data: before }} />}
          {after && <Text role="caption" text={before ? word("becomes") : only} />}
          {after && <Text role="callout" text={{ data: after }} />}
        </Stack>,
      );
    }
    flush();
    return <>{parts}</>;
  }
  /** What a change says and the buttons to decide it, for a card, a sheet or a list. */
  function useChange({ report, id, readOnly = false, onSource }: ChangeCardProps) {
    const now = useReport(report);
    const change = now.changes.find((c) => c.id === id);
    const { said, busy, held, ask } = useAnswer(report, id + " " + change?.status);
    if (!change)
      return {
        title: word("changes"),
        body: <ui.Text role="footnote" text={word("missingProposal")} />,
        actions: null,
      };
    const { status, outdated, blocked, origin, base } = change;
    const paused = readOnly || !!now.failure;
    const comments = now.state?.comments ?? [];
    const losing = comments.filter((c) => !readOnly && change.comments.includes(c.id));
    const lost = comments.filter((c) => change.detached.includes(c.id));
    const reasons = [outdated && word("outdated"), blocked].filter((reason) => !!reason);
    const [needed] = change.needs;
    // Both keep their element from one change to the next, and with it the keyboard focus.
    const button = (
      key: "main" | "other",
      label: Label,
      run: () => Promise<ReportAnswer>,
      off = false,
    ) => (
      <ui.Button
        key={key}
        size="sm"
        variant={key === "main" && status === "open" && !outdated ? "primary" : "secondary"}
        label={held === key ? word("retryWrite") : label}
        busy={busy === key}
        disabled={held !== key && (paused || off)}
        onPress={() => void press(key, run)}
      />
    );
    async function press(key: string, run: () => Promise<ReportAnswer>) {
      // The next change stands in the same place. Nobody has read it yet when the second press of a double click
      // or of a held key arrives.
      const early = Date.now() - (decidedAt.get(report) ?? 0) < TWICE_MS;
      if (held && !early) report.draft.retry();
      if (early || held || (await ask(key, run))) decidedAt.set(report, Date.now());
    }
    let decision: ReactNode[];
    // Only the sentence that says why. Nothing the author does with this card would change that.
    if (status === "undone" && blocked) decision = [];
    else if (status === "open")
      decision = [
        button("other", word("reject"), () => report.reject(id)),
        button("main", word(outdated ? "renew" : "accept"), () => report.accept(id), !!blocked),
      ];
    else if (wentIn(change))
      decision = [button("main", uiWord("undo"), () => report.undo(id), !!blocked)];
    else if (status === "undone")
      decision = [button("main", uiWord("redo"), () => report.redo(id), !!blocked)];
    else decision = [button("main", word("reopen"), () => report.renew(id), !!blocked)];
    const title = now.state && findGroup(now.state, id)?.title;
    return {
      // The words that tell it from another change stand right below.
      title: title === undefined ? change.title : { data: title },
      body: (
        <ui.Stack gap={2}>
          <Edits edits={change.edits} />
          {losing.map((c) => (
            <ui.Text key={c.id} role="footnote" text={word("loosens", { text: c.text })} />
          ))}
          {lost.map((c) => (
            <ui.Text key={c.id} role="footnote" text={word("loosened", { text: c.text })} />
          ))}
          {!readOnly &&
            reasons.map((reason, i) => <ui.Text key={i} role="footnote" text={reason} />)}
          {!readOnly && needed && (
            <ui.Inline>
              <ui.Button
                variant="link"
                size="sm"
                label={word("showNeeded")}
                onPress={() => void report.open(needed)}
              />
            </ui.Inline>
          )}
          {said}
        </ui.Stack>
      ),
      actions: !readOnly && decision.length > 0 && <ui.Inline>{decision}</ui.Inline>,
      more:
        origin && onSource
          ? {
              label: word("changeActions"),
              items: [{ id: "source", label: word("source"), run: () => onSource(origin, base) }],
            }
          : undefined,
    };
  }
  function ChangeCard(props: ChangeCardProps) {
    const change = useChange(props);
    const { place } = useSteps(props.report, props.id);
    return (
      <ui.Stack gap={2}>
        <Head place={place} more={change.more} />
        <Told {...change} />
      </ui.Stack>
    );
  }
  /** What stands under the first line of a card. */
  function Told({ title, body, actions }: Omit<Open<R>, "more">) {
    return (
      <>
        <SmallTitle>
          <ui.Text role="headline" text={title} />
        </SmallTitle>
        {body}
        {actions && <ui.Stack align="end">{actions}</ui.Stack>}
      </>
    );
  }
  /** A change in a list, with the steps to the others. */
  function OpenItem({ onClose, ...props }: ChangeListProps & { id: string; onClose: () => void }) {
    const change = useChange(props);
    return (
      <ui.Stack gap={2}>
        <Head {...useSteps(props.report, props.id)} more={change.more} onClose={onClose} />
        <Told {...change} />
      </ui.Stack>
    );
  }
  function Heading({ label, count }: { label: Label; count: number }) {
    const { Inline, Text } = ui;
    const formatter = useFormatter();
    return (
      <Inline gap={2}>
        <Text role="footnote" text={label} />
        {count > 0 && <Text role="footnote" text={{ data: formatter.count(count) }} />}
      </Inline>
    );
  }
  function Head({ place, steps, more, onClose }: HeadProps<R>) {
    const { Text, Inline, Menu, Button } = ui;
    const about = <Text role="footnote" text={place} />;
    if (!more && !steps && !onClose) return about;
    const walk = <Inline gap={0}>{steps}</Inline>;
    return (
      <Inline gap={1} spread>
        {about}
        <ToEdge>
          <Inline gap={0}>
            {more ? (
              <Menu layout="inline" {...more}>
                {walk}
              </Menu>
            ) : (
              walk
            )}
            {onClose && (
              <Button
                variant="quiet"
                size="sm"
                iconOnly
                icon="close"
                label={uiWord("close")}
                onPress={onClose}
              />
            )}
          </Inline>
        </ToEdge>
      </Inline>
    );
  }
  function useSteps(report: OpenReport, id: string) {
    const { Button } = ui;
    const now = useReport(report);
    const waiting = openChanges(now.changes);
    const at = waiting.findIndex((c) => c.id === id);
    const change = now.changes.find((c) => c.id === id);
    const step = (label: Label, icon: "chevron-left" | "chevron-right", next: number) => (
      <Button
        variant="quiet"
        size="sm"
        iconOnly
        icon={icon}
        label={label}
        disabled={!waiting[next]}
        onPress={() => void report.open(waiting[next]?.id)}
      />
    );
    if (at < 0 || waiting.length < 2)
      return { place: at >= 0 || !change ? word("pending") : stateOf(change), steps: null };
    return {
      place: word("changeIndex", { n: at + 1, total: waiting.length }),
      steps: (
        <>
          {step(word("previous"), "chevron-left", at - 1)}
          {step(word("following"), "chevron-right", at + 1)}
        </>
      ),
    };
  }
  function ChangeList({ report, readOnly = false, onSource }: ChangeListProps) {
    const now = useReport(report);
    useShow(report, "changes");
    const waiting = openChanges(now.changes);
    const chosen = now.focus?.kind === "change" ? now.focus.id : undefined;
    const [closed, close] = useState<string>();
    const [pressed, press] = useState<string>();
    if (chosen !== undefined && closed !== undefined) close(undefined);
    // The last one stays where it was decided, with its undo.
    const last = useRef<string>(undefined);
    // One is spelled out from the start, so there is something to decide without a choice first.
    const current = (closed === undefined ? [chosen, waiting[0]?.id, last.current] : []).find(
      (id) => now.changes.some((c) => c.id === id),
    );
    if (waiting.some((c) => c.id === current)) last.current = current;
    const above = now.changes.filter(
      (c) => c.status === "open" || (c.id === current && c.id === last.current),
    );
    const earlier = now.changes.filter((c) => !above.includes(c));
    const leave = () => {
      close(current);
      press(undefined);
      report.close();
    };
    const item = (change: ReportChange) =>
      change.id === current ? (
        // The next change takes the place of the decided one, and its buttons keep the keyboard focus.
        <Spot
          key="current"
          current={chosen}
          onEscape={leave}
          takesFocus={pressed !== undefined && pressed === chosen}
        >
          <ui.Card>
            <OpenItem
              report={report}
              id={change.id}
              readOnly={readOnly}
              onClose={leave}
              {...(onSource && { onSource })}
            />
          </ui.Card>
        </Spot>
      ) : (
        <Spot key={change.id} takesFocus={change.id === closed}>
          <Line
            title={change.title}
            about={change.status === "open" ? undefined : stateOf(change)}
            onPress={() => {
              close(undefined);
              press(change.id);
              void report.open(change.id);
            }}
          />
        </Spot>
      );
    if (!now.changes.length)
      return now.state ? <ui.Text role="footnote" text={word("noChanges")} /> : <></>;
    return (
      <ui.Stack gap={5}>
        {above.length > 0 && (
          <ui.Stack gap={1}>
            <Heading label={word("openSuggestions")} count={waiting.length} />
            {above.map(item)}
          </ui.Stack>
        )}
        {earlier.length > 0 && (
          <ui.Stack gap={1}>
            <Heading label={word("earlierChanges")} count={earlier.length} />
            {earlier.map(item)}
          </ui.Stack>
        )}
      </ui.Stack>
    );
  }
  return {
    useAnswer,
    useSay,
    Line,
    useChange,
    useSteps,
    Head,
    Heading,
    ChangeCard,
    ChangeList,
  };
}
