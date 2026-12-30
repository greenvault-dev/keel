import type { AgentRequest } from "@keel-kit/agent-contract";
import type {
  Author,
  ChatRow,
  ChatState,
  ChatStore,
  ModeOptions,
  ToolFact,
  ToolFormat,
  ToolView,
} from "@keel-kit/chat-state";
import type { ThreadSource } from "@keel-kit/chat-state/threads";
import type { Label, MessageRef } from "@keel-kit/copy";
import type { KeyboardSlot } from "@keel-kit/device";
import type { ReloadHolds } from "@keel-kit/installable";
import type { FrameScheduler } from "@keel-kit/motion";
import type {
  ActionOf,
  IconOf,
  PrimitiveComponents,
  ReadingPositionProps,
  RowAction,
  RowKindOf,
  RowKindSpec,
  SendKey,
  SpeakerOf,
  UiRegistry,
} from "@keel-kit/ui-contracts";
import type { ComponentType, JSX, ReactNode } from "react";
import type { Runnable } from "./outcomes.ts";
export interface ContentModules {
  Markdown: ComponentType<{ text: string; streaming: boolean }>;
  Code: ComponentType<{ language: string; text: string }>;
}
export interface ChatRegistryFragment {
  rowKinds: { thread: RowKindSpec<"rename" | "remove"> };
  actions: { rename: RowAction; remove: RowAction };
}
export type ChatRegistry = UiRegistry & ChatRegistryFragment;
/** Something a person can do about what the assistant did. Its `done` is a word such as "Undone". */
export interface ResultAction<R extends UiRegistry> extends Runnable {
  label: Label;
  icon?: IconOf<R>;
  /** Offered in the menu only, not on a button. */
  menuOnly?: boolean;
  /** The registry's action that stands for it behind a swipe, in a row that has a `kind`. */
  swipe?: ActionOf<R>;
}
/** What the app offers where its limit ended the last answer, such as "Raise and continue". */
export interface LimitAction extends Pick<Runnable, "run"> {
  label: Label;
}
export interface ResultRowProps<R extends UiRegistry> {
  /** The key of the chat's row. The row keeps what came of its actions under it when it scrolls away. */
  id: string;
  title: Label;
  /** One short line beside the title, or under it with `onOpen`. */
  line?: Label;
  /** The line stands out, because somebody has to do something there. For a row with `onOpen` or a `kind`. */
  calls?: boolean;
  icon?: IconOf<R>;
  /** Hand in only what works now. New words or other actions start the row afresh. */
  actions?: readonly ResultAction<R>[];
  /** Opens what the title names. The title is then a button, and with `kind` a press on the row does this. */
  onOpen?(this: void): void;
  /** Draws it as this kind of the registry's Row, with the actions behind its swipe and in its menu. */
  kind?: RowKindOf<R>;
  /** The mouse or the keyboard focus came to the row or left it, so that the app can point out the place. */
  onPoint?(this: void, active: boolean): void;
}
export type ProductRenderer<R extends UiRegistry> = (
  row: Extract<ChatRow, { kind: "product" }>,
  ui: PrimitiveComponents<R, ReactNode>,
  chat: Pick<ChatUi<R>, "ResultRow">,
) => ReactNode;
export interface ChatUiOptions<R extends UiRegistry> {
  ui: PrimitiveComponents<R, ReactNode> & { useReducedMotion?(this: void): boolean };
  content: ContentModules;
  scheduler: FrameScheduler;
  speakerFor(a: Author): SpeakerOf<R>;
  holds?: ReloadHolds;
  products?: Readonly<Record<string, ProductRenderer<R>>>;
  toolFormats?: readonly ToolFormat[];
  /** What a person has to know before allowing this step and its input does not say, such as what it leaves out. It is
   * a hook, so the open question follows what it reads. The facts stand behind those of the format. */
  useRequestFacts?(this: void, request: AgentRequest, sessionKey: string): readonly ToolFact[];
  toolBody?: Partial<Record<ToolView["body"]["kind"], ComponentType<{ view: ToolView }>>>;
  chainCollapse: { afterSteps: number };
  onUnauthenticated?(): void;
}
export interface ComposerOptions {
  onFocusChange?(this: void, focused: boolean): void;
  placeholder: MessageRef;
  sendKey?: SendKey;
  images: boolean;
  slot?: KeyboardSlot;
  /** What the mode control needs from the app; false hides it. Without it the control follows the session. */
  modes?: ModeOptions | false;
  /** The app's own controls in the row under the draft, after the mode control. */
  controls?: ReactNode;
}
export interface StoreProps {
  store: ChatStore;
}
export interface ModePickerProps extends StoreProps, ModeOptions {}
export interface TranscriptProps extends StoreProps, ReadingPositionProps {
  /** Brings a message on screen and gives it the focus. Each object asks once. */
  showItem?: { readonly itemId: string };
  onReachStart?(this: void): void;
  /**
   * Stands at the last answer when a limit ended it, for whoever may raise that limit. Once `run` has resolved to
   * nothing, the chat goes on by itself. Without it the line says only that the limit was reached.
   */
  limitAction?: LimitAction;
  /** A standalone transcript can route a quotation, the selected words or the whole message, to a composer. */
  onQuote?(this: void, text: string): void;
  /** Where the first stop of the Tab key, "Skip to message box", leads. A `Chat` leads to its own message box. */
  onSkip?(this: void): void;
}
export interface Attachment {
  attachComposer?(this: void, h: { focus(this: void, prefill?: string): void }): () => void;
}
export interface ChatProps extends TranscriptProps, Attachment {
  empty?: ReactNode;
  composer: ComposerOptions;
}
export interface RequestProps extends StoreProps {
  row: Extract<ChatRow, { kind: "request" }>;
}
export interface ThreadProps {
  source: ThreadSource;
  selected?: string;
  onSelect(this: void, key: string): void;
  onRename?(this: void, key: string, title: string): void;
  onRemove?(this: void, key: string): void;
}
export interface ChatUi<R extends UiRegistry> {
  Chat(this: void, p: ChatProps): JSX.Element;
  Transcript(this: void, p: TranscriptProps): JSX.Element;
  Composer(this: void, p: StoreProps & ComposerOptions & Attachment): JSX.Element | null;
  /** The mode control on its own. Nothing with fewer than two modes or in a read-only chat. */
  ModePicker(this: void, p: ModePickerProps): JSX.Element | null;
  RequestCard(this: void, p: RequestProps): JSX.Element;
  /** What the assistant did, with what can be done about it. Product renderers get it as their third argument. */
  ResultRow(this: void, p: ResultRowProps<R>): JSX.Element;
  ToolChain(this: void, p: { row: Extract<ChatRow, { kind: "chain" }> }): JSX.Element;
  ConnectionNotice(this: void, p: { state: ChatState }): JSX.Element | null;
  ThreadList(this: void, p: ThreadProps): JSX.Element;
  useChat(this: void, store: ChatStore): ChatState;
  useSmoothText(text: string, streaming: boolean): string;
  readonly ui: ChatUiOptions<R>["ui"];
}
