// Server-Sent Events framing: encode events and decode a text/event-stream incrementally. The module is
// self-contained (no keel import, platform neutral) so that it can move to base as one file once a second
// package needs it.

/** One event as the stream carries it. `id` is the event's own id field, when it set one. */
export interface SseEvent {
  readonly data: string;
  readonly id?: string;
  readonly event?: string;
  /** The reconnection time the event asked for, in ms. */
  readonly retry?: number;
}

const NEWLINE = /\r\n|\r|\n/;

/** Refuses a field value that would break the framing: a line break, or a NUL in an id. */
function checkField(name: string, value: string): void {
  if (NEWLINE.test(value) || (name === "id" && value.includes("\0")))
    throw new RangeError(
      `an SSE ${name} must not contain a line break${name === "id" ? " or NUL" : ""}`,
    );
}

/**
 * One event as text, ending in the blank line that dispatches it. Data with line breaks becomes one
 * `data:` line per line. Throws RangeError for an id or event name with a line break and for a retry that
 * is not a whole number from 0: those are bugs of the caller. RangeError, not result's InvariantError,
 * because this module imports nothing of keel.
 */
export function encodeSseEvent(e: SseEvent): string {
  let out = "";
  if (e.retry !== undefined) {
    if (!Number.isSafeInteger(e.retry) || e.retry < 0)
      throw new RangeError(`an SSE retry must be a whole number from 0, not ${e.retry}`);
    out += `retry: ${e.retry}\n`;
  }
  if (e.event !== undefined) {
    checkField("event", e.event);
    out += `event: ${e.event}\n`;
  }
  if (e.id !== undefined) {
    checkField("id", e.id);
    out += `id: ${e.id}\n`;
  }
  for (const line of e.data.split(NEWLINE)) out += `data: ${line}\n`;
  return `${out}\n`;
}

/** A comment line: ignored by every reader, it keeps proxies and the connection from idling out. */
export function encodeSseComment(text = ""): string {
  checkField("comment", text);
  return text === "" ? ":\n\n" : `: ${text}\n\n`;
}

/** Decodes text pushed in arbitrary pieces; a line or a CRLF may be split across pieces. */
export interface SseDecoder {
  /** Takes the next piece of text and returns the events it completed. */
  push(text: string): SseEvent[];
  /** The stream ended: an event without its closing blank line is discarded, as the standard says. */
  end(): SseEvent[];
}

/** The event stream interpretation of the HTML standard, without the reconnect state of EventSource. */
export function createSseDecoder(): SseDecoder {
  let pending = "";
  let first = true;
  /** A piece ended in CR: a LF at the start of the next piece belongs to that line break. */
  let afterCr = false;
  let data: string[] = [];
  let id: string | undefined;
  let event: string | undefined;
  let retry: number | undefined;

  const dispatch = (out: SseEvent[]): void => {
    if (data.length > 0)
      out.push({
        data: data.join("\n"),
        ...(id === undefined ? {} : { id }),
        ...(event === undefined || event === "" ? {} : { event }),
        ...(retry === undefined ? {} : { retry }),
      });
    data = [];
    id = undefined;
    event = undefined;
    retry = undefined;
  };

  const line = (text: string, out: SseEvent[]): void => {
    if (text === "") return dispatch(out);
    if (text.startsWith(":")) return;
    const colon = text.indexOf(":");
    const name = colon === -1 ? text : text.slice(0, colon);
    let value = colon === -1 ? "" : text.slice(colon + 1);
    if (value.startsWith(" ")) value = value.slice(1);
    switch (name) {
      case "data":
        data.push(value);
        break;
      case "event":
        event = value;
        break;
      case "id":
        if (!value.includes("\0")) id = value;
        break;
      case "retry":
        if (/^[0-9]+$/.test(value)) retry = Number(value);
        break;
      default:
        break;
    }
  };

  return {
    push(text) {
      let input = text;
      if (afterCr && input.startsWith("\n")) input = input.slice(1);
      afterCr = false;
      if (input === "") return [];
      if (first) {
        first = false;
        if (input.startsWith("﻿")) input = input.slice(1);
      }
      const out: SseEvent[] = [];
      let buffer = pending + input;
      for (;;) {
        const m = NEWLINE.exec(buffer);
        if (m === null) break;
        // A CR at the very end may be the first half of a CRLF split across pieces.
        const end = m.index + m[0].length;
        if (m[0] === "\r" && end === buffer.length) afterCr = true;
        line(buffer.slice(0, m.index), out);
        buffer = buffer.slice(end);
      }
      pending = buffer;
      return out;
    },
    end() {
      pending = "";
      data = [];
      id = undefined;
      event = undefined;
      retry = undefined;
      return [];
    },
  };
}

/**
 * Reads a byte stream as UTF-8 events and hands each to `onEvent` as soon as it is complete. Resolves when
 * the stream ends; rejects when reading it fails (for example on an abort). `onEvent` returning false stops
 * reading and cancels the stream.
 */
export async function readSseStream(
  body: ReadableStream<Uint8Array>,
  onEvent: (e: SseEvent) => boolean | void,
): Promise<void> {
  const decoder = createSseDecoder();
  const text = new TextDecoder();
  const reader = body.getReader();
  try {
    for (;;) {
      const { done, value } = await reader.read();
      const events = done
        ? [...decoder.push(text.decode()), ...decoder.end()]
        : decoder.push(text.decode(value, { stream: true }));
      for (const e of events) {
        if (onEvent(e) === false) {
          await reader.cancel().catch(() => {});
          return;
        }
      }
      if (done) return;
    }
  } finally {
    reader.releaseLock();
  }
}
