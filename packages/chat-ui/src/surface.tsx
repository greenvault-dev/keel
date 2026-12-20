import {
  type ChainStep,
  type ChatRow,
  type ChatState,
  describeTool,
  drainStep,
  quoteMessage,
  type ToolView,
} from "@keel-kit/chat-state";

import { parseAnsi } from "@keel-kit/chat-state/ansi";
import type { Label } from "@keel-kit/copy";
import { type ReactNode, useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { createControls } from "./controls.tsx";
import { createCard } from "./request.tsx";
import { data, imageSource, useChat, word } from "./shared.ts";
import type {
  ChatProps,
  ChatRegistry,
  ChatUi,
  ChatUiOptions,
  StoreProps,
  TranscriptProps,
} from "./types.ts";

function identity(r: ChatRow) {
  return JSON.stringify([
    r.kind,
    r.kind === "request" ? r.via : r.kind === "product" ? r.type : null,
    r.key,
  ]);
}
function outcome(row: Extract<ChatRow, { kind: "turn" }>) {
  return word(row.outcome === "failed" ? "turnError" : row.outcome);
}
function noMotionPreference() {
  return false;
}

export function createChatUi<R extends ChatRegistry>(o: ChatUiOptions<R>): ChatUi<R> {
  const { ui, content, scheduler } = o,
    RequestCard = createCard(o),
    { Composer, ThreadList } = createControls(o);
  const useReduced = ui.useReducedMotion ?? noMotionPreference;
  function useSmoothText(text: string, streaming: boolean) {
    const reduced = useReduced(),
      [visible, set] = useState(text);
    const target = useRef(text);
    const immediate = !streaming || reduced || !text.startsWith(visible);
    useLayoutEffect(() => {
      target.current = text;
      if (immediate) set(text);
    }, [text, immediate]);
    const running = !immediate && visible.length < text.length;
    useEffect(() => {
      if (!running) return undefined;
      let last = scheduler.now();
      function tick(now: number) {
        const dt = now - last,
          next = target.current;
        last = now;
        set((prev) => {
          if (!next.startsWith(prev)) return next;
          let n = drainStep(prev.length, next.length, dt);
          if (n > 0 && n < next.length && /[\uD800-\uDBFF]/u.test(next.charAt(n - 1))) n++;
          return next.slice(0, n);
        });
        cancel = scheduler.request(tick);
      }
      let cancel = scheduler.request(tick);
      return () => cancel();
    }, [running]);
    return immediate ? text : visible;
  }
  function Message({ row }: { row: Extract<ChatRow, { kind: "text" }> }) {
    const text = useSmoothText(row.text, row.streaming);
    return (
      <ui.Message speaker={o.speakerFor(row.author)} streaming={row.streaming}>
        <content.Markdown text={text} streaming={row.streaming} />
      </ui.Message>
    );
  }
  function Body({ view, running }: { view: ToolView; running: boolean }) {
    const b = view.body,
      Custom = o.toolBody?.[b.kind];
    if (Custom) return <Custom view={view} />;
    switch (b.kind) {
      case "none":
        return null;
      case "code":
        return <content.Code language="text" text={b.text} />;
      case "ansi":
        return (
          <content.Code
            language="shell"
            text={parseAnsi(b.text)
              .map((r) => r.text)
              .join("")}
          />
        );
      case "markdown":
        return <content.Markdown streaming={running} text={b.text} />;
      case "pairs":
        return <ui.KeyValue items={b.pairs.map(([k, v]) => ({ key: data(k), value: data(v) }))} />;
      default:
        throw Error("Unknown tool body");
    }
  }
  function Step({ step }: { step: ChainStep }) {
    const { item, view, children } = step,
      [folded, set] = useState(true);
    const info = item.tool && describeTool(item.tool, o.toolFormats);
    const title = info?.phrasing?.activity ?? view?.title ?? word("thinking");
    const label = step.waiting
      ? word("waiting")
      : step.running
        ? word("running")
        : item.status === "completed"
          ? word("toolDone")
          : item.status === "failed"
            ? word("toolFailed")
            : item.status === "denied"
              ? word("denied")
              : item.status === "cancelled"
                ? word("cancelled")
                : undefined;
    const body = (
      <>
        {info && <ui.Code label={word("rawInput")} code={data(info.raw)} wrap />}
        {view && <Body view={view} running={step.running} />}
        {item.text && <content.Markdown text={item.text} streaming={!item.final} />}
        {children.map((child) => (
          <Step key={child.item.itemId} step={child} />
        ))}
      </>
    );
    return item.kind === "text" ? (
      <ui.Message
        speaker={o.speakerFor({ role: "subagent", agentId: item.parentId ?? item.itemId })}
        streaming={!item.final}
      >
        {body}
      </ui.Message>
    ) : (
      <ui.Stack gap={0}>
        <ui.Card
          title={title}
          {...(label && { subtitle: label })}
          foldable
          folded={folded}
          onToggle={set}
        >
          {body}
        </ui.Card>
        {!info?.phrasing && view?.subject && <ui.Text text={data(view.subject)} />}
      </ui.Stack>
    );
  }
  function ToolChain({ row }: { row: Extract<ChatRow, { kind: "chain" }> }) {
    const [folded, set] = useState<boolean>();
    return (
      <ui.Card
        title={row.waiting ? word("waiting") : row.running ? word("running") : word("steps")}
        foldable
        folded={folded ?? (row.steps.length > o.chainCollapse.afterSteps && !row.waiting)}
        onToggle={set}
      >
        {row.steps.map((step) => (
          <Step key={step.item.itemId} step={step} />
        ))}
      </ui.Card>
    );
  }
  function render(row: ChatRow, store: StoreProps["store"]): ReactNode {
    switch (row.kind) {
      case "prompt":
        return (
          <ui.Message speaker={o.speakerFor(row.author)}>
            <ui.Stack align="start" gap={1}>
              {row.parts.map((part, i) =>
                part.type === "text" ? (
                  <ui.Text key={i} text={data(part.text)} />
                ) : (
                  <ui.Image key={i} alt={word("image")} src={imageSource(part)} />
                ),
              )}
              {row.delivery === "send_failed" || row.delivery === "failed" ? (
                <ui.Text text={row.failure ?? word("failed")} />
              ) : (
                (row.delivery === "sending" ||
                  row.delivery === "queued" ||
                  row.delivery === "withdrawn") && <ui.Text text={word(row.delivery)} />
              )}
              {store.getState().mode === "live" &&
                (row.delivery === "queued" || row.delivery === "send_failed") && (
                  <ui.Inline wrap>
                    {row.delivery === "send_failed" && (
                      <ui.Button label={word("retry")} onPress={() => void store.retry(row.key)} />
                    )}
                    <ui.Button
                      variant="quiet"
                      label={word("withdraw")}
                      onPress={() => void store.withdraw(row.key)}
                    />
                  </ui.Inline>
                )}
            </ui.Stack>
          </ui.Message>
        );
      case "text":
        return <Message row={row} />;
      case "chain":
        return <ToolChain row={row} />;
      case "boundary":
        return <ui.Divider />;
      case "request":
        return <RequestCard row={row} store={store} />;
      case "notice":
        return (
          <ui.Text
            text={
              row.notice.message
                ? data(row.notice.message)
                : word(row.notice.kind === "other" ? "notice" : row.notice.kind)
            }
          />
        );
      case "turn":
        return row.outcome === "completed" ? (
          <ui.Divider />
        ) : (
          <ui.Text text={row.error ? data(row.error) : outcome(row)} />
        );
      case "product": {
        const renderer =
          o.products && Object.hasOwn(o.products, row.type) ? o.products[row.type] : undefined;
        return renderer ? renderer(row, ui) : <ui.Text text={word("missing")} />;
      }
      default:
        throw Error("Unknown row");
    }
  }
  function Transcript({ store, onReachStart, onQuote, ...reading }: TranscriptProps) {
    const { rows, key, mode } = useChat(store);
    function message(row: ChatRow) {
      const body = render(row, store);
      const text =
        row.kind === "text"
          ? row.text
          : row.kind === "prompt"
            ? row.parts.flatMap((part) => (part.type === "text" ? [part.text] : [])).join("\n")
            : "";
      if (!text.trim()) return body;
      return (
        <ui.Menu
          label={word("messageActions")}
          surface="message"
          items={[
            { id: "copy", label: word("copyMessage"), copy: text },
            ...(onQuote && mode === "live"
              ? [
                  {
                    id: "quote",
                    label: word("quoteMessage"),
                    run() {
                      const state = store.getState();
                      if (state.key === key && state.mode === "live") onQuote(text);
                    },
                  },
                ]
              : []),
          ]}
        >
          {body}
        </ui.Menu>
      );
    }
    return (
      <ui.VirtualList
        {...reading}
        key={key}
        items={rows}
        label={word("conversation")}
        itemKey={identity}
        anchor="end"
        host="self"
        holdPrependDuringGesture
        {...(onReachStart && { onStartReached: onReachStart })}
        renderItem={(row) => <ui.Inset space={2}>{message(row)}</ui.Inset>}
      />
    );
  }
  function ConnectionNotice({ state }: { state: ChatState }) {
    const expired = state.auth === "expired";
    useEffect(() => {
      if (expired) o.onUnauthenticated?.();
    }, [expired, state.key]);
    if (!expired && state.connection === "live") return null;
    return <ui.Tag label={word(expired ? "expired" : state.connection)} />;
  }
  function Announcements({ store }: StoreProps) {
    const [events, set] = useState<Label[]>([]);
    useEffect(() => {
      let prev = store.getState();
      return store.subscribe(() => {
        const next = store.getState(),
          added: Label[] = [];
        if (prev.connection !== next.connection || prev.auth !== next.auth)
          added.push(word(next.auth === "expired" ? "expired" : next.connection));
        if (next.rows !== prev.rows && next.connection === "live" && prev.connection === "live") {
          const known = new Set(
            prev.rows
              .filter((r) => r.kind === "turn" || r.kind === "request" || r.kind === "product")
              .map(identity),
          );
          for (const r of next.rows) {
            if (r.kind !== "turn" && r.kind !== "request" && r.kind !== "product") continue;
            if (known.has(identity(r))) continue;
            if (r.kind === "turn") added.push(outcome(r));
            else if (r.kind === "product" || r.state === "open")
              added.push(
                r.kind === "request" && r.request.tool
                  ? describeTool(r.request.tool, o.toolFormats).title
                  : r.kind === "request" && r.request.kind !== "permission" && r.request.title
                    ? data(r.request.title)
                    : word("waiting"),
              );
          }
        }
        prev = next;
        if (added.length) set((queue) => [...queue, ...added.flatMap((l) => [l, data("")])]);
      });
    }, [store]);
    const first = events[0];
    useEffect(
      () => (first ? scheduler.request(() => set((queue) => queue.slice(1))) : undefined),
      [first],
    );
    return <ui.LiveRegion hidden text={first ?? data("")} />;
  }
  const Chat = ({ store, composer, empty, attachComposer, ...transcript }: ChatProps) => {
    const { Stack } = ui;
    const state = useChat(store);
    const handle = useRef<{ focus(): void } | null>(null);
    const connect = useCallback<NonNullable<ChatProps["attachComposer"]>>(
      (composerHandle) => {
        handle.current = composerHandle;
        const detach = attachComposer?.(composerHandle);
        return () => {
          handle.current = null;
          detach?.();
        };
      },
      [attachComposer],
    );
    function quote(text: string) {
      store.setDraft(quoteMessage(store.getState().draft, text));
      handle.current?.focus();
    }
    return (
      <Stack fill gap={0} key={state.key}>
        <ConnectionNotice state={state} />
        {state.rows.length === 0 && empty ? (
          <Stack fill>{empty}</Stack>
        ) : (
          <Transcript store={store} onQuote={quote} {...transcript} />
        )}
        <Composer store={store} {...composer} attachComposer={connect} />
        <Announcements store={store} />
      </Stack>
    );
  };
  return {
    ui,
    Chat,
    Composer,
    ThreadList,
    Transcript,
    ToolChain,
    ConnectionNotice,
    RequestCard,
    useChat,
    useSmoothText,
  };
}
