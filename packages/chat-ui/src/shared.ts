import { type ChatState, type ChatStore, chatCopy, type Draft } from "@keel-kit/chat-state";
import { type DataLabel, type MessageRef, msg } from "@keel-kit/copy";
import { useCallback, useSyncExternalStore } from "react";
export function word(key: keyof typeof chatCopy.messages): MessageRef {
  return msg(chatCopy, key);
}
export function useChat(store: ChatStore): ChatState {
  const subscribe = useCallback((cb: () => void) => store.subscribe(cb), [store]);
  const snapshot = () => store.getState();
  return useSyncExternalStore(subscribe, snapshot, snapshot);
}
export function imageSource(part: NonNullable<Draft["attachments"]>[number]): string {
  return "data:" + part.mediaType + ";base64," + part.data;
}
export function data(value: unknown): DataLabel {
  return { data: typeof value === "string" ? value : (JSON.stringify(value) ?? "") };
}
