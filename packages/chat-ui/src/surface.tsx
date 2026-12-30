import {
  type ChainStep,
  type ChatRow,
  type ChatState,
  type ChatStore,
  describeTool,
  drainStep,
  heldBack,
  quoteMessage,
  type ToolView,
} from "@keel-kit/chat-state";

import { parseAnsi } from "@keel-kit/chat-state/ansi";
import { stateWord } from "@keel-kit/chat-state/threads";
import type { Label } from "@keel-kit/copy";
import type { MenuHit, ReadingPositionProps } from "@keel-kit/ui-contracts";
import {
  type ReactNode,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { acted, arrange, asks, type ShownRow, waits } from "./arrange.ts";
import { createControls } from "./controls.tsx";
import { createEnding, leftOff } from "./ending.tsx";
import { createFacts, hasFacts } from "./facts.tsx";
import { createCard } from "./request.tsx";
import { createResultRow, ResultScope } from "./result.tsx";
import { data, imageSource, useChat, useOutcomeLine, word } from "./shared.ts";
import type { ChatSurface } from "./surfaces.ts";
import type {
  ChatProps,
  ChatRegistry,
  ChatUi,
  ChatUiOptions,
  StoreProps,
  TranscriptProps,
} from "./types.ts";

function identity(r: ShownRow) {
  if (r.kind === "working") return r.kind;
  return JSON.stringify([
    r.kind,
    r.kind === "request" ? r.via : r.kind === "product" ? r.type : null,
    r.key,
  ]);
}
function turnWord(row: Extract<ChatRow, { kind: "turn" }>) {
  return row.ending ? stateWord(row.ending) : word("completed");
}
/** Whether an output is a data structure and not a text. */
function isNotation(body: ToolView["body"]) {
  return "text" in body && /^\s*[[{]/u.test(body.text);
}
function noMotionPreference() {
  return false;
}
const storeIds = new WeakMap<ChatStore, number>();
let stores = 0;
/** An app replaces a chat's store, for example with other access. The new one starts empty and replays. */
function storeId(store: ChatStore) {
  const id = storeIds.get(store) ?? ++stores;
  storeIds.set(store, id);
  return id;
}
const asked = new WeakMap<object, { key: string }>();
/** What the list is asked to show. The same request stays one, also for a list that starts anew. */
function askFor(
  request: NonNullable<TranscriptProps["showItem"]>,
  { transcript }: ChatState,
  rows: readonly ShownRow[],
) {
  // A row goes by the id that the sender gave it.
  const id = transcript.items.get(request.itemId)?.clientId ?? request.itemId;
  const row = asked.has(request)
    ? undefined
    : rows.find((r) => r.kind !== "working" && r.key === id);
  if (row) asked.set(request, { key: identity(row) });
  return asked.get(request);
}
type Place = NonNullable<ReadingPositionProps["initialPosition"]>;
/** Keeps the reading position of one chat for the list that takes over from this one. */
function usePlace(key: string, reading: ReadingPositionProps): ReadingPositionProps {
  const { initialPosition, onPositionChange } = reading;
  const kept = useRef<{ key: string; place: Place | undefined }>(undefined);
  const place = kept.current?.key === key ? kept.current.place : initialPosition;
  return {
    ...(place && { initialPosition: place }),
    onPositionChange(position) {
      kept.current = { key, place: position ?? undefined };
      onPositionChange?.(position);
    },
  };
}

export function createChatUi<R extends ChatRegistry>(o: ChatUiOptions<R>): ChatUi<R> {
  const { ui, content, scheduler } = o,
    RequestCard = createCard(o),
    ResultRow = createResultRow<R>(o),
    Facts = createFacts(o),
    Ending = createEnding(o),
    { Composer, ModePicker, ThreadList } = createControls(o);
  const useReduced = ui.useReducedMotion ?? noMotionPreference;
  function useSmoothText(text: string, streaming: boolean) {
    const reduced = useReduced(),
      [shown, set] = useState(text);
    const target = useRef(text);
    const immediate = !streaming || reduced || !text.startsWith(shown);
    useLayoutEffect(() => {
      target.current = text;
      if (immediate) set(text);
    }, [text, immediate]);
    const running = !immediate && shown.length < text.length;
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
    return immediate ? text : shown;
  }
  function Message({ row }: { row: Extract<ChatRow, { kind: "text" }> }) {
    const text = useSmoothText(row.text, row.streaming);
    return (
      <ui.Message speaker={o.speakerFor(row.author)} nameHidden streaming={row.streaming}>
        <content.Markdown text={text} streaming={row.streaming} />
      </ui.Message>
    );
  }
  function Body({ view, running, failed }: { view: ToolView; running: boolean; failed: boolean }) {
    const b = view.body,
      Custom = o.toolBody?.[b.kind];
    if (Custom) return <Custom view={view} />;
    switch (b.kind) {
      case "none":
        return null;
      case "code":
        // Why a step failed is mostly a sentence, so all of it has to be readable.
        return failed ? (
          <ui.Code code={data(b.text)} wrap />
        ) : (
          <content.Code language="text" text={b.text} />
        );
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
  function useStepLine(): (step: ChainStep) => Label {
    const line = useOutcomeLine();
    return (step) => {
      const { item, view } = step;
      const info = item.tool && describeTool(item.tool, o.toolFormats);
      const title = info?.title ?? view?.title ?? word("thought");
      const outcome = step.outcome ?? heldBack(item, o.toolFormats);
      if (outcome) return line(outcome, title);
      if (step.waiting) return line({ word: word("waiting") }, title);
      if (step.running) return info ? (info.running ?? title) : word("thinking");
      if (item.status === "failed") return line({ word: word("toolFailed") }, title);
      if (item.status === "cancelled")
        return line({ word: word(item.lost ? "interrupted" : "cancelled") }, title);
      return info?.done ?? title;
    };
  }
  function Step({ step }: { step: ChainStep }) {
    const { item, view, children } = step,
      outcome = step.outcome ?? heldBack(item, o.toolFormats),
      [folded, set] = useState(true);
    const line = useStepLine();
    if (item.kind === "text")
      return (
        <ui.Message
          speaker={o.speakerFor({ role: "subagent", agentId: item.parentId ?? item.itemId })}
          streaming={!item.final}
        >
          <content.Markdown text={item.text} streaming={!item.final} />
        </ui.Message>
      );
    const info = item.tool && describeTool(item.tool, o.toolFormats);
    const told = !!info && (info.plan !== undefined || hasFacts(info));
    // What a tool the app has put into words answers in its own notation is for the model.
    const output =
      !outcome && view && view.body.kind !== "none" && !(info?.described && isNotation(view.body));
    const foldable = told || !!output || !!item.text || children.length > 0;
    return (
      <ui.Card
        variant="plain"
        title={line(step)}
        busy={step.running && !step.waiting}
        {...(outcome?.reason && { subtitle: outcome.reason })}
        {...(foldable && { foldable, folded, onToggle: set })}
      >
        {info?.plan !== undefined && <content.Markdown text={info.plan} streaming={false} />}
        {info && hasFacts(info) && <Facts whole description={info} />}
        {output && <Body view={view} running={step.running} failed={item.status === "failed"} />}
        {item.text && <content.Markdown text={item.text} streaming={!item.final} />}
        {children.map((child) => (
          <Step key={child.item.itemId} step={child} />
        ))}
      </ui.Card>
    );
  }
  function ToolChain({ row }: { row: Extract<ShownRow, { kind: "chain" }> }) {
    const [chosen, set] = useState<boolean>();
    const line = useStepLine();
    const { steps, running, waiting, working = false } = row;
    // At work it is one line that only changes its words. The steps behind it show with the answer.
    const grouped = working || (steps.length > 1 && steps.length > o.chainCollapse.afterSteps);
    const folded = chosen ?? !waiting;
    // One step that did something names the folded group. Several are counted.
    const did = folded && !working ? acted(steps) : [];
    const named = steps.findLast((step) => step.running) ?? (did.length === 1 ? did[0] : undefined);
    return (
      <ui.Card
        variant="plain"
        busy={grouped && (running || working) && !waiting}
        {...(grouped && {
          title: waiting
            ? word("waiting")
            : named
              ? line(named)
              : working
                ? word("thinking")
                : word("steps", { n: steps.length }),
          foldable: true,
          folded,
          onToggle: set,
        })}
      >
        {steps.map((step) => (
          <Step key={step.item.itemId} step={step} />
        ))}
      </ui.Card>
    );
  }
  function Prompt({
    row,
    store,
    nameHidden,
    onWithdrawn,
  }: {
    row: Extract<ChatRow, { kind: "prompt" }>;
    store: ChatStore;
    nameHidden: boolean;
    /** Its text is back in the message box. */
    onWithdrawn: (() => void) | undefined;
  }) {
    const live = store.getState().mode === "live",
      failed = row.delivery === "send_failed" || row.delivery === "failed",
      quiet = row.delivery === "queued" || row.delivery === "withdrawn";
    async function withdraw() {
      const result = await store.withdraw(row.key);
      if (result.ok && result.value.status === "ok") onWithdrawn?.();
    }
    const takeBack = (
      <ui.Button
        variant={quiet ? "link" : "quiet"}
        {...(quiet && { size: "sm" as const })}
        label={word("withdraw")}
        onPress={() => void withdraw()}
      />
    );
    return (
      <ui.Message
        speaker={o.speakerFor(row.author)}
        nameHidden={nameHidden}
        {...(quiet && {
          under: (
            <ui.Inline gap={3} wrap>
              <ui.LiveRegion text={word(row.delivery === "queued" ? "queued" : "withdrawn")} />
              {live && row.delivery === "queued" && takeBack}
            </ui.Inline>
          ),
        })}
      >
        <ui.Stack align="start" gap={1}>
          {row.parts.map((part, i) =>
            part.type === "text" ? (
              <ui.Text key={i} text={data(part.text)} />
            ) : (
              <ui.Image key={i} alt={word("image")} src={imageSource(part)} />
            ),
          )}
          {failed && <ui.Text text={row.failure ?? word("failed")} />}
          {live && row.delivery === "send_failed" && (
            <ui.Inline wrap>
              <ui.Button label={word("retry")} onPress={() => void store.retry(row.key)} />
              {takeBack}
            </ui.Inline>
          )}
        </ui.Stack>
      </ui.Message>
    );
  }
  function render(
    row: ShownRow,
    { store, onSkip, limitAction }: TranscriptProps,
    onePerson: boolean,
  ): ReactNode {
    switch (row.kind) {
      case "working":
        return <ui.Card variant="plain" title={word("thinking")} busy children={null} />;
      case "prompt":
        return <Prompt row={row} store={store} nameHidden={onePerson} onWithdrawn={onSkip} />;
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
        return leftOff(row) ? (
          <Ending row={row} store={store} limitAction={limitAction} />
        ) : (
          <ui.Text role="caption" text={row.error ? data(row.error) : turnWord(row)} />
        );
      case "product": {
        const renderer =
          o.products && Object.hasOwn(o.products, row.type) ? o.products[row.type] : undefined;
        return renderer ? (
          <ResultScope value={JSON.stringify([store.getState().key, row.type])}>
            {renderer(row, ui, { ResultRow })}
          </ResultScope>
        ) : (
          <ui.Text text={word("missing")} />
        );
      }
      default:
        throw Error("Unknown row");
    }
  }
  // oxlint-disable-next-line unicorn/consistent-function-scoping -- it draws Rows, which belongs to this binding
  function Transcript({ store, initialPosition, onPositionChange, ...p }: TranscriptProps) {
    const { key } = useChat(store);
    const reading = usePlace(key, {
      ...(initialPosition && { initialPosition }),
      ...(onPositionChange && { onPositionChange }),
    });
    // A changed store has its own rows and its own count of sent messages, so its list starts anew.
    return <Rows key={storeId(store)} store={store} {...p} {...reading} />;
  }
  function Rows(props: TranscriptProps) {
    const { store, onReachStart, onQuote, onSkip, showItem, limitAction: _, ...reading } = props;
    const { initialPosition, onPositionChange } = reading;
    const state = useChat(store);
    const { rows, transcript, key, mode, connection, localSendCount = 0 } = state;
    const shown = useMemo(() => arrange(state, o.toolFormats), [state]);
    const lead = showItem && askFor(showItem, state, shown);
    // The newest question and all that follows it, and a card that waits further up.
    const newest = shown.findLastIndex((row) => row.kind === "prompt");
    const open = shown.findIndex((row) => row.kind !== "working" && asks(transcript, row));
    const from = newest + 1 < shown.length ? newest + 1 : Math.max(newest, 0);
    const onePerson = useMemo(() => {
      const people = new Set(
        rows.flatMap((r) => (r.kind === "prompt" ? [o.speakerFor(r.author)] : [])),
      );
      return people.size < 2 && !people.has(o.speakerFor({ role: "assistant" }));
    }, [rows]);
    const [away, setAway] = useState(initialPosition !== undefined),
      /** The rows there were when the reader left the end. */
      [known, setKnown] = useState<ReadonlySet<string>>(),
      [jumps, setJumps] = useState(0);
    useEffect(() => {
      if (!away) setKnown(undefined);
      else if (!known && connection === "live" && rows.length)
        setKnown(new Set(rows.map(identity)));
    }, [away, known, connection, rows]);
    // A log that is read again can bring older rows too. New is only what follows the last row the reader left.
    // A message that waits stays below all that comes.
    const read = rows.filter((r) => !waits(transcript, r));
    const fresh =
      away && known && connection !== "resyncing"
        ? read.slice(read.findLastIndex((r) => known.has(identity(r))) + 1)
        : [];
    const news = fresh.some((r) => asks(transcript, r))
      ? word("newQuestion")
      : fresh.some((r) => r.kind === "text")
        ? word("newAnswer")
        : undefined;
    function message(row: ShownRow) {
      const body = render(row, props, onePerson);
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
          surface={"message" satisfies ChatSurface}
          more="on-demand"
          layout="block"
          items={[
            { id: "copy-message", label: word("copyMessage"), icon: "copy", copy: text },
            ...(onQuote && mode === "live"
              ? [
                  {
                    id: "quote",
                    label: word("quoteMessage"),
                    run(hit: MenuHit) {
                      const now = store.getState();
                      if (now.key === key && now.mode === "live") onQuote(hit.text || text);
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
      <>
        <ui.VirtualList
          {...reading}
          onPositionChange={(position) => {
            setAway(position !== null);
            onPositionChange?.(position);
          }}
          items={shown}
          label={word("conversation")}
          itemKey={identity}
          anchor="end"
          endRequest={localSendCount + jumps}
          {...(lead && { showItem: lead })}
          host="self"
          holdPrependDuringGesture
          tabFrom={open < 0 ? from : Math.min(open, from)}
          {...(onSkip && { skip: { label: word("skip"), onPress: onSkip } })}
          {...(away && {
            jump: {
              label: news ?? word("newest"),
              labelHidden: !news,
              onPress: () => setJumps((n) => n + 1),
            },
          })}
          {...(onReachStart && { onStartReached: onReachStart })}
          renderItem={(row) => (
            // Words, results and the message field start on the line that the title of a bar starts on.
            <ui.Inset space={2} inline={4}>
              {message(row)}
            </ui.Inset>
          )}
        />
      </>
    );
  }
  function ConnectionNotice({ state }: { state: ChatState }) {
    const expired = state.auth === "expired";
    useEffect(() => {
      if (expired) o.onUnauthenticated?.();
    }, [expired, state.key]);
    if (!expired && state.connection === "live") return null;
    const lost = expired || state.connection === "offline";
    return (
      <ui.Inset space={2} inline={4}>
        <ui.Tag
          tone={lost ? "warning" : "neutral"}
          label={word(expired ? "expired" : state.connection)}
        />
      </ui.Inset>
    );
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
            if (r.kind === "turn") added.push(turnWord(r));
            else if (asks(next.transcript, r))
              added.push(
                r.kind === "request" && r.request.tool
                  ? describeTool(r.request.tool, o.toolFormats).question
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
  const Chat = ({
    store,
    composer,
    empty,
    attachComposer,
    initialPosition,
    onPositionChange,
    ...transcript
  }: ChatProps) => {
    const { Stack } = ui;
    const state = useChat(store);
    // The transcript itself goes away while a new store is still empty.
    const reading = usePlace(state.key, {
      ...(initialPosition && { initialPosition }),
      ...(onPositionChange && { onPositionChange }),
    });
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
          <Transcript
            store={store}
            onQuote={quote}
            {...(state.mode === "live" && { onSkip: () => handle.current?.focus() })}
            {...transcript}
            {...reading}
          />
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
    ModePicker,
    ThreadList,
    Transcript,
    ResultRow,
    ToolChain,
    ConnectionNotice,
    RequestCard,
    useChat,
    useSmoothText,
  };
}
