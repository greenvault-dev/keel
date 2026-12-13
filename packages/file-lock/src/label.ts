// The label a lock records: one line, no URL, no credential. The record is readable by anyone who can read
// the lock's directory, so the lock writes every label through this and never refuses one.
import { createRedactor } from "@keel-kit/log/redact";

/** What a URL in a label is written as. */
export const LABEL_URL_TEXT = "[url]";

const shapes = createRedactor();

/**
 * A URL with its scheme, or a bare `://`; the `=` of `--base-url=` is not part of a scheme, so the name stays.
 * Semicolons that end a word stay after the URL: in `curl https://a; sleep 1` the `;` ends the command.
 */
const URL_PATTERN = /[A-Za-z][A-Za-z0-9+.-]*:\/\/\S*?(?=;*(?:\s|$))|:\/\//g;
/** Line breaks with the blanks around them: several lines read as one line of `;`-separated parts. */
const LINE_BREAK = /[^\S\r\n]*[\r\n]+\s*/g;

/**
 * The label as the lock records it: line breaks become `; `, a URL becomes LABEL_URL_TEXT and any
 * credential shape log knows becomes log's REDACTED. `deploy to https://host.example/x` is recorded as
 * `deploy to [url]`. Idempotent; never throws.
 */
export function lockLabel(text: string): string {
  return shapes.text(text.replace(URL_PATTERN, LABEL_URL_TEXT).replace(LINE_BREAK, "; "));
}
