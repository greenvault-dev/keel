import type {
  Author,
  ChatRow,
  ChatState,
  ChatStore,
  ToolFormat,
  ToolView,
} from "@keel-kit/chat-state";
import type { ThreadSource } from "@keel-kit/chat-state/threads";
import type { MessageRef } from "@keel-kit/copy";
import type { KeyboardSlot } from "@keel-kit/device";
import type { ReloadHolds } from "@keel-kit/installable";
import type { FrameScheduler } from "@keel-kit/motion";
import type {
  PrimitiveComponents,
  ReadingPositionProps,
  RowAction,
  RowKindSpec,
  SendKey,
  SpeakerOf,
  UiRegistry,
} from "@keel-kit/ui-contracts";
import type { ComponentType, JSX, ReactNode } from "react";
export interface ContentModules {
  Markdown: ComponentType<{ text: string; streaming: boolean }>;
  Code: ComponentType<{ language: string; text: string }>;
}
export interface ChatRegistryFragment {
  rowKinds: { thread: RowKindSpec<"rename" | "remove"> };
  actions: { rename: RowAction; remove: RowAction };
}
export type ChatRegistry = UiRegistry & ChatRegistryFragment;
export type ProductRenderer<R extends UiRegistry> = (
  row: Extract<ChatRow, { kind: "product" }>,
  ui: PrimitiveComponents<R, ReactNode>,
) => ReactNode;
export interface ChatUiOptions<R extends UiRegistry> {
  ui: PrimitiveComponents<R, ReactNode> & { useReducedMotion?(this: void): boolean };
  content: ContentModules;
  scheduler: FrameScheduler;
  speakerFor(a: Author): SpeakerOf<R>;
  holds?: ReloadHolds;
  products?: Readonly<Record<string, ProductRenderer<R>>>;
  toolFormats?: readonly ToolFormat[];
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
}
export interface StoreProps {
  store: ChatStore;
}
export interface TranscriptProps extends StoreProps, ReadingPositionProps {
  onReachStart?(this: void): void;
  /** A standalone transcript can route a quotation to a host composer. */
  onQuote?(this: void, text: string): void;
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
  RequestCard(this: void, p: RequestProps): JSX.Element;
  ToolChain(this: void, p: { row: Extract<ChatRow, { kind: "chain" }> }): JSX.Element;
  ConnectionNotice(this: void, p: { state: ChatState }): JSX.Element | null;
  ThreadList(this: void, p: ThreadProps): JSX.Element;
  useChat(this: void, store: ChatStore): ChatState;
  useSmoothText(text: string, streaming: boolean): string;
  readonly ui: ChatUiOptions<R>["ui"];
}
