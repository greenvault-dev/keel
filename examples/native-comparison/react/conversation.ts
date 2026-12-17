import { useCallback, useEffect, useRef, useState } from "react";
import { AccessibilityInfo } from "react-native";
import passage from "../shared/passage.json";

export { passage };
export interface Message {
  id: number;
  author: string;
  text: string;
  replyTo?: number;
}

const { templates, actions, reply } = passage;

function history(start: number, count: number): Message[] {
  return Array.from({ length: count }, (_, index) => {
    const id = start + index;
    const template = templates[((id % templates.length) + templates.length) % templates.length];
    return { id, ...template };
  });
}

// IDs stay contiguous across concurrent sends and history prepends.
function indexOfId(rows: Message[], id: number) {
  return id - rows[0].id;
}

export function useConversation() {
  const [messages, setMessages] = useState(() => history(0, passage.count));
  const [saved, setSaved] = useState<ReadonlySet<number>>(() => new Set());
  const [streamId, setStreamId] = useState<number | null>(null);
  const [replyTo, selectReply] = useState<number>();
  const byId = (id?: number) => (id === undefined ? undefined : messages[indexOfId(messages, id)]);
  const next = useRef(passage.count);
  const [decision, decide] = useState<"approve" | "decline" | null>(null);

  function older() {
    setMessages((rows) => [...history(rows[0].id - passage.pageSize, passage.pageSize), ...rows]);
    AccessibilityInfo.announceForAccessibility(actions.older.outcome);
  }

  const toggle = useCallback((id: number) => {
    setSaved((previous) => {
      const updated = new Set(previous);
      if (!updated.delete(id)) updated.add(id);
      return updated;
    });
  }, []);

  function send(text: string) {
    const message = { id: next.current++, author: "You", text, replyTo };
    selectReply(undefined);
    setMessages((rows) => [...rows, message]);
    AccessibilityInfo.announceForAccessibility(actions.send.outcome);
  }

  function stream() {
    if (streamId !== null) return;
    const id = next.current++;
    setMessages((rows) => [...rows, { id, author: reply.author, text: "" }]);
    setStreamId(id);
  }

  useEffect(() => {
    if (streamId === null) return undefined;
    let cursor = 0;
    const timer = setInterval(() => {
      const chunk = reply.chunks[cursor++];
      setMessages((rows) => {
        const index = indexOfId(rows, streamId);
        const row = rows[index];
        const updated = rows.slice();
        updated[index] = { ...row, text: row.text + chunk };
        return updated;
      });
      if (cursor === reply.chunks.length) {
        clearInterval(timer);
        setStreamId(null);
        AccessibilityInfo.announceForAccessibility(actions.stream.outcome);
      }
    }, reply.intervalMs);
    return () => clearInterval(timer);
  }, [streamId]);

  return {
    messages,
    selectReply,
    selected: byId(replyTo),
    byId,
    older,
    send,
    stream,
    streamId,
    saved,
    toggle,
    decision,
    decide,
  };
}
