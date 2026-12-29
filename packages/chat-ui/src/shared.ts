import {
  type ChatState,
  type ChatStore,
  chatCopy,
  type Draft,
  type Outcome,
} from "@keel-kit/chat-state";
import { type ArgsTuple, type DataLabel, type Label, type MessageRef, msg } from "@keel-kit/copy";
import { useLabel } from "@keel-kit/copy/react";
import { useCallback, useSyncExternalStore } from "react";
export function word<K extends keyof typeof chatCopy.messages>(
  key: K,
  ...args: ArgsTuple<(typeof chatCopy.messages)[K]>
): MessageRef {
  return msg(chatCopy, key, ...args);
}
export function useChat(store: ChatStore): ChatState {
  const subscribe = useCallback((cb: () => void) => store.subscribe(cb), [store]);
  const snapshot = () => store.getState();
  return useSyncExternalStore(subscribe, snapshot, snapshot);
}
export function imageSource(part: NonNullable<Draft["attachments"]>[number]): string {
  return "data:" + part.mediaType + ";base64," + part.data;
}
/** One line for what came of something: "Denied · Send the report to Mira". */
export function useOutcomeLine(): (outcome: Outcome, name: Label) => DataLabel {
  const { text } = useLabel();
  return ({ word: said }, name) => ({ data: text(said) + " · " + text(name) });
}
export function data(value: unknown): DataLabel {
  return { data: typeof value === "string" ? value : (JSON.stringify(value) ?? "") };
}
