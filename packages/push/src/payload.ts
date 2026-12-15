// The notification payload: what the server sends and the service worker shows.

import { InvariantError } from "@keel-kit/result/invariant";
import { z } from "zod";
import { hasControlChar } from "./text.ts";

/** One notification. `url` is a same-origin path the worker opens on click. */
export interface PushPayload<A extends string = string> {
  kind: string;
  title: string;
  body: string;
  url: `/${string}`;
  /** The collapse key: a later notification with the same tag replaces the earlier one. */
  tag?: string;
  /** Alert again when replacing a notification with the same tag. Needs `tag`. */
  renotify?: boolean;
  actions?: readonly { action: A; title: string }[];
  data?: Record<string, string>;
}

/**
 * The largest payload, as UTF-8 JSON bytes, that fits one Web Push record: 4096 bytes on the wire minus
 * the 103 bytes aes128gcm adds (measured with web-push 4.0.0's encrypt).
 */
export const PUSH_PAYLOAD_MAX_BYTES = 3993;

// A path on this origin: one leading slash, not followed by a second slash or a backslash (which browsers
// read as a host), and no backslash or control character anywhere.
const SAME_ORIGIN_PATH = /^\/(?![/\\])[^\\]*$/;

const isPath = (v: string): v is `/${string}` => SAME_ORIGIN_PATH.test(v) && !hasControlChar(v);

const action = z.object({ action: z.string(), title: z.string() });

const payloadShape = z.object({
  kind: z.string().min(1),
  title: z.string(),
  body: z.string(),
  url: z.string().refine(isPath, "url must be a same-origin path"),
  tag: z.string().min(1).optional(),
  renotify: z.boolean().optional(),
  actions: z.array(action).optional(),
  data: z.record(z.string(), z.string()).optional(),
});
type PayloadShape = z.infer<typeof payloadShape>;

/**
 * The rules that span fields, one owner for the worker's schema and the server's vetSend: renotify needs a
 * tag, and every action counted as known needs a non-empty title.
 */
function crossFieldRules(isKnown: (id: string) => boolean) {
  return (p: PayloadShape, ctx: z.RefinementCtx): void => {
    if (p.renotify === true && p.tag === undefined)
      ctx.addIssue({ code: "custom", path: ["renotify"], message: "renotify needs a tag" });
    p.actions?.forEach((a, i) => {
      if (isKnown(a.action) && a.title.trim() === "")
        ctx.addIssue({
          code: "custom",
          path: ["actions", i, "title"],
          message: "an action needs a title",
        });
    });
  };
}

/**
 * The payload schema for a closed set of action ids. Each action in actionIds must carry a non-empty
 * title. Every action needs string action and title fields. The worker drops unknown ids after that
 * shape check, even when their title is blank. `url` must be a same-origin path, and `renotify` needs a `tag` (a
 * browser refuses to show one without it). The parsed result strips unknown fields. The sender checks every action title and sends the original payload.
 */
export function pushPayloadSchema<const A extends string>(
  actionIds: readonly A[],
): z.ZodType<PushPayload<A>> {
  if (actionIds.some((id) => id.trim() === ""))
    throw new InvariantError("pushPayloadSchema: an action id is empty");
  const known: ReadonlySet<string> = new Set(actionIds);
  const isKnown = (id: string): id is A => known.has(id);
  return payloadShape.superRefine(crossFieldRules(isKnown)).transform((p): PushPayload<A> => {
    if (!isPath(p.url)) throw new InvariantError("pushPayloadSchema: url passed the refinement");
    const out: PushPayload<A> = { kind: p.kind, title: p.title, body: p.body, url: p.url };
    if (p.tag !== undefined) out.tag = p.tag;
    if (p.renotify !== undefined) out.renotify = p.renotify;
    if (p.actions !== undefined)
      out.actions = p.actions.flatMap((a) =>
        isKnown(a.action) ? [{ action: a.action, title: a.title }] : [],
      );
    if (p.data !== undefined) out.data = p.data;
    return out;
  });
}

const anyActionSchema = payloadShape.superRefine(crossFieldRules(() => true));

/**
 * Why a worker's pushPayloadSchema would refuse this payload, counting every action as known, or undefined
 * when it would show it. The type admits payloads the schema refuses (`url: "//host/x"`, `renotify` without
 * a tag, an empty kind or action title), so the server checks with this before the wire (vetSend) and an app
 * may check before it enqueues a push.
 */
export function payloadProblem(p: PushPayload): string | undefined {
  const r = anyActionSchema.safeParse(p);
  if (r.success) return undefined;
  const issue = r.error.issues[0];
  if (issue === undefined) return "the payload is malformed";
  return issue.path.length === 0 ? issue.message : `${issue.path.join(".")}: ${issue.message}`;
}

/** The UTF-8 byte length of a payload as it is sent. */
export function payloadBytes(p: PushPayload): number {
  return new TextEncoder().encode(JSON.stringify(p)).length;
}
