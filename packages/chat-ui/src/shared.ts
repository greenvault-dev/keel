import {
  type ChatState,
  type ChatStore,
  chatCopy,
  type Draft,
  type ToolDescription,
} from "@keel-kit/chat-state";
import { type ArgsTuple, type DataLabel, type MessageRef, msg } from "@keel-kit/copy";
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
export function inputLabel({ redacted }: ToolDescription): MessageRef {
  return word(redacted ? "redactedInput" : "inputValue");
}
export function data(value: unknown): DataLabel {
  return { data: typeof value === "string" ? value : (JSON.stringify(value) ?? "") };
}
