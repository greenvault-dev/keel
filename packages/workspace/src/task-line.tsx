// The small line under the name of a task, and what opens from it. It needs a renderer and no workspace.
import { chatCopy } from "@keel-kit/chat-state";
import {
  type Step,
  type ThreadSummary,
  threadLine,
  threadState,
} from "@keel-kit/chat-state/threads";
import { type Label, msg } from "@keel-kit/copy";
import { useLabel } from "@keel-kit/copy/react";
import { anchorRef, type PrimitiveComponents, type UiRegistry } from "@keel-kit/ui-contracts";
import {
  type ComponentType,
  type CSSProperties,
  type ReactNode,
  useId,
  useMemo,
  useState,
} from "react";
import { joined, word } from "./copy.ts";

export interface TaskLineProps {
  /** Where the conversation stands. Without it, and when there is nothing to say, the line counts the steps. */
  thread?: Pick<ThreadSummary, "phase" | "ending" | "unseen" | "steps"> | undefined;
  /** All of the steps, as `stepsOf` reads them from a transcript. */
  steps?: readonly Step[] | undefined;
  /** The names of what it may change and may read, and the tools that ask first. */
  canChange?: readonly Label[] | undefined;
  canRead?: readonly Label[] | undefined;
  asksBefore?: readonly Label[] | undefined;
  /** How much of its limit is used, from 0 to 1. Leave it out where there is no limit. */
  used?: number | undefined;
}

type Vars = CSSProperties & Record<`--${string}`, string>;
const REGULAR: Vars = {
  display: "contents",
  "--ui-text-label-weight": "var(--ui-text-body-weight)",
};
const STRONG: Vars = {
  display: "contents",
  "--ui-text-label-weight": "var(--ui-text-headline-weight)",
};
/** The step it is on stands out from what is done and what is to come. */
const STEP = {
  done: REGULAR,
  working: STRONG,
  waiting: STRONG,
  todo: { ...REGULAR, color: "var(--ui-color-fg-muted)" },
} as const satisfies Record<string, Vars>;
/** One width for all tasks: a long step breaks, and the card stays beside the report. */
const CARD: CSSProperties = { inlineSize: "calc(var(--ui-space-16) * 4.5)", maxInlineSize: "100%" };

/** What the task does now, as a small line for `Bar`. A press opens its steps and what it may do. Nothing for a task
 * without any of these. */
export function createTaskLine<R extends UiRegistry>(
  ui: Pick<
    PrimitiveComponents<R, ReactNode>,
    | "Button"
    | "Divider"
    | "Icon"
    | "Inline"
    | "KeyValue"
    | "Popover"
    | "Progress"
    | "Stack"
    | "Text"
  >,
): ComponentType<TaskLineProps> {
  const { Button, Divider, Icon, Inline, KeyValue, Popover, Progress, Stack, Text } = ui;
  const MARKS = {
    done: <Icon icon="check" size="sm" label={word("stepDone")} />,
    working: <Progress shape="ring" label={word("stepNow")} />,
    waiting: <Progress shape="ring" value={0} label={word("stepNow")} />,
    todo: (
      <span style={{ display: "contents" }} aria-hidden>
        <Progress shape="ring" value={0} label={{ data: "" }} />
      </span>
    ),
  } as const;
  return function TaskLine({
    thread,
    steps = [],
    canChange = [],
    canRead = [],
    asksBefore = [],
    used,
  }: TaskLineProps) {
    const { text } = useLabel();
    const id = useId();
    const anchor = useMemo(() => anchorRef(id), [id]);
    const [open, set] = useState(false);
    const names = (list: readonly Label[]) => ({ data: list.map(text).join(", ") });
    const facts = [
      ...(canChange.length ? [{ key: word("canChange"), value: names(canChange) }] : []),
      ...(canRead.length ? [{ key: word("canRead"), value: names(canRead) }] : []),
      ...(asksBefore.length ? [{ key: word("asksBefore"), value: names(asksBefore) }] : []),
      ...(used === undefined
        ? []
        : [{ key: word("limit"), value: word("used", { n: Math.round(used * 100) }) }]),
    ];
    const total = steps.length || (thread?.steps?.total ?? 0);
    if (!total && !facts.length) return null;
    const now = thread ? threadLine(thread) : [];
    const line = now.length
      ? joined(now, text)
      : total
        ? msg(chatCopy, "steps", { n: total })
        : word("about");
    const state = thread && threadState(thread);
    // The step it is on turns while it works. After an end nobody is on it, so it is one of those to come.
    const current =
      state === "working" ? "working" : !thread || state === "needs_input" ? "waiting" : "todo";
    return (
      <>
        <Text role="footnote" text={{ data: "" }}>
          <Button
            anchor={anchor}
            size="sm"
            variant="quiet"
            label={line}
            expanded={open}
            onPress={() => set(!open)}
          />
        </Text>
        <Popover
          label={word("about")}
          open={open}
          anchor={anchor}
          align="start"
          onDismiss={() => set(false)}
        >
          <div style={CARD}>
            <Stack gap={3}>
              {steps.length > 0 && (
                <Stack gap={3}>
                  {steps.map(({ title, status }, i) => {
                    const mark = status === "now" ? current : status;
                    return (
                      // oxlint-disable-next-line react/no-array-index-key -- a step has no ID, and its place is what it is
                      <span key={i} style={STEP[mark]}>
                        <Inline gap={2}>
                          {MARKS[mark]}
                          <Text role="label" text={{ data: title }} />
                        </Inline>
                      </span>
                    );
                  })}
                </Stack>
              )}
              {steps.length > 0 && facts.length > 0 && <Divider />}
              {facts.length > 0 && <KeyValue size="sm" items={facts} />}
            </Stack>
          </div>
        </Popover>
      </>
    );
  };
}
