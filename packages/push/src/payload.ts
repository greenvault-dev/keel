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

/**
 * The payload schema for a closed set of action ids. Each action must be in actionIds and carry a
 * non-empty title; unknown actions are dropped. `url` must be a same-origin path, and `renotify` needs a
 * `tag` (a browser refuses to show one without it). Unknown fields are stripped.
 */
export function pushPayloadSchema<const A extends string>(
  actionIds: readonly A[],
): z.ZodType<PushPayload<A>> {
  if (actionIds.some((id) => id.trim() === ""))
    throw new InvariantError("pushPayloadSchema: an action id is empty");
  const known: ReadonlySet<string> = new Set(actionIds);
  const isKnown = (id: string): id is A => known.has(id);
  const action = z.object({ action: z.string(), title: z.string() });
  return z
    .object({
      kind: z.string().min(1),
      title: z.string(),
      body: z.string(),
      url: z.string().refine(isPath, "url must be a same-origin path"),
      tag: z.string().min(1).optional(),
      renotify: z.boolean().optional(),
      actions: z.array(action).optional(),
      data: z.record(z.string(), z.string()).optional(),
    })
    .superRefine((p, ctx) => {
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
    })
    .transform((p): PushPayload<A> => {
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

/** The UTF-8 byte length of a payload as it is sent. */
export function payloadBytes(p: PushPayload): number {
  return new TextEncoder().encode(JSON.stringify(p)).length;
}
