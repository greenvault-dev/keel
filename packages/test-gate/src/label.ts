// The label a gate writes into its lock record: the command line and the working folder, in one line, with
// no URL and no secret. Internal and pure, so the rules are table-tested.
import { basename } from "node:path";
import { LABEL_URL_TEXT, lockLabel } from "@keel-kit/file-lock";
import { createRedactor, isSecretName, REDACTED } from "@keel-kit/log/redact";

/** The longest command line a lock label carries, so a waiting gate's message stays one line. */
export const LABEL_COMMAND_MAX = 120;

/** What a URL in the command line is written as: file-lock's own text, since file-lock owns the label rules. */
export const URL_TEXT: string = LABEL_URL_TEXT;

const shapes = createRedactor();

/** `--name=value`, `-n=value` or `NAME=value`. */
const ASSIGNMENT = /^(-{0,2}([A-Za-z0-9_.-]+))=(.*)$/s;
/** A flag written alone, whose value may be the next argument: `--token`, `-p`. */
const FLAG = /^-{1,2}([A-Za-z0-9_.-]+)$/;

/** One argument with its value hidden when its name says it is a secret, then through log's credential shapes. */
function argText(arg: string, previous: string | undefined): string {
  if (previous !== undefined) {
    const flag = FLAG.exec(previous);
    if (flag?.[1] !== undefined && isSecretName(flag[1]) && !arg.startsWith("-")) return REDACTED;
  }
  const assigned = ASSIGNMENT.exec(arg);
  if (assigned?.[1] !== undefined && assigned[2] !== undefined && isSecretName(assigned[2]))
    return `${assigned[1]}=${REDACTED}`;
  return shapes.text(arg);
}

/**
 * `<command line> in <cwd>`, as file-lock records a label: one line, never a URL. file-lock's lockLabel turns
 * line breaks into `; ` and a URL into URL_TEXT; on top of that, the value of an argument named like a
 * secret (`--token=...`, `--password ...`, `API_KEY=...`) and any credential shape log knows become log's
 * REDACTED. Redaction runs before the command
 * line is cut to LABEL_COMMAND_MAX, so a cut never leaves part of a secret.
 */
export function gateLabel(command: string, args: readonly string[], cwd: string): string {
  const words = [basename(command), ...args.map((a, i) => argText(a, args[i - 1]))];
  const line = lockLabel(words.join(" "));
  const short =
    line.length > LABEL_COMMAND_MAX ? `${line.slice(0, LABEL_COMMAND_MAX - 3)}...` : line;
  return `${short} in ${lockLabel(cwd)}`;
}
