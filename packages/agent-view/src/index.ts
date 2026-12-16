import type { ToolRef } from "@keel-kit/agent-contract";
import type { Cancel, Json } from "@keel-kit/base";
import { type CopyNamespace, defineCopy } from "@keel-kit/copy";
import { defineEventTypes, type EventTypeRegistry } from "@keel-kit/event-log";
import type { LogRow } from "@keel-kit/event-log/feed";
import {
  defineFailures,
  err,
  type FailureOf,
  type Failures,
  ok,
  type Result,
} from "@keel-kit/result";
import type { AnchorRef, Highlighter } from "@keel-kit/ui-contracts";
import { z } from "zod";

const messages = {
  unavailable: "This view is unavailable",
  failed: "The action could not be completed",
} as const;
export const agentViewCopy: CopyNamespace<"agent-view", typeof messages> = defineCopy({
  id: "agent-view",
  baseLocale: "en",
  messages,
  translations: {
    de: {
      unavailable: "Diese Ansicht ist nicht verfügbar",
      failed: "Die Aktion konnte nicht abgeschlossen werden",
    },
  },
});

export const CLIENT_TOOL_NAMES = [
  "describe_view",
  "run_view_action",
  "highlight",
  "navigate",
] as const;
export const CLIENT_TOOLS: readonly ToolRef[] = CLIENT_TOOL_NAMES.map((name) => ({
  name,
  family: "other",
}));
const id = z.string().min(1);
export const requestSchema: z.ZodType<UiRequest> = z.strictObject({
  type: z.literal("ui.request"),
  id,
  tabId: id.exactOptional(),
  tool: id,
  input: z.json(),
});
export type UiRequest = {
  type: "ui.request";
  id: string;
  tabId?: string;
  tool: string;
  input: Json;
};
export type UiEventBody =
  | UiRequest
  | { type: "ui.claimed"; id: string; tabId: string }
  | { type: "ui.answered"; id: string; ok: boolean }
  | { type: "ui.expired"; id: string };
export const uiEventTypes: EventTypeRegistry = defineEventTypes<Record<string, z.ZodType>>({
  prefix: "ui.",
  version: 1,
  types: {
    "ui.request": requestSchema,
    "ui.claimed": z.strictObject({ type: z.literal("ui.claimed"), id, tabId: id }),
    "ui.answered": z.strictObject({ type: z.literal("ui.answered"), id, ok: z.boolean() }),
    "ui.expired": z.strictObject({ type: z.literal("ui.expired"), id }),
  },
});
export const ViewFailures: Failures<
  Record<"unknown_view" | "unknown_action" | "invalid_input" | "action_failed", {}>
> = defineFailures({
  unknown_view: z.object({}),
  unknown_action: z.object({}),
  invalid_input: z.object({}),
  action_failed: z.object({}),
});
export type ViewFailure = FailureOf<typeof ViewFailures>;
export type UiAnswer = Result<Json, ViewFailure>;
const failure = (code: ViewFailure["kind"]): UiAnswer => err(ViewFailures.make(code, code, {}));
export interface ViewAction {
  name: string;
  description: string;
  outward: boolean;
  inputSchema: Json;
  prepare(input: Json): Result<() => Promise<Json> | Json, ViewFailure>;
}
export function defineAction<S extends z.ZodType>(o: {
  name: string;
  description: string;
  input: S;
  outward?: boolean;
  run(i: z.infer<S>): Promise<Json> | Json;
}): ViewAction {
  return {
    name: o.name,
    description: o.description,
    outward: o.outward ?? false,
    inputSchema: z.json().parse(z.toJSONSchema(o.input, { io: "input" })),
    prepare(input) {
      const parsed = o.input.safeParse(input);
      return parsed.success
        ? ok(() => o.run(parsed.data))
        : err(ViewFailures.make("invalid_input", "Invalid action input", {}));
    },
  };
}
export interface ViewDef {
  id: string;
  state(): Json;
  actions: readonly ViewAction[];
  elements?: Record<string, AnchorRef>;
}
export type UiSnapshot = {
  route: string;
  views: { id: string; state: Json; actions: Omit<ViewAction, "prepare">[]; elements: string[] }[];
};
export interface ViewRegistry {
  register(v: ViewDef): Cancel;
  snapshot(route: string): UiSnapshot;
  target(view: string, element: string): AnchorRef | undefined;
  run(
    view: string,
    action: string,
    input: Json,
    beforeOutward?: () => Promise<boolean>,
  ): Promise<UiAnswer>;
}
export function createViewRegistry(): ViewRegistry {
  const views = new Map<string, ViewDef>();
  return {
    register(v) {
      views.set(v.id, v);
      return () => {
        if (views.get(v.id) === v) views.delete(v.id);
      };
    },
    snapshot(route) {
      return {
        route,
        views: Array.from(views.values(), (v) => ({
          id: v.id,
          state: v.state(),
          elements: Object.keys(v.elements ?? {}),
          actions: v.actions.map(({ name, description, outward, inputSchema }) => ({
            name,
            description,
            outward,
            inputSchema,
          })),
        })),
      };
    },
    target(view, element) {
      const a = views.get(view)?.elements;
      return a && Object.hasOwn(a, element) ? a[element] : undefined;
    },
    async run(view, action, input, beforeOutward) {
      const v = views.get(view);
      if (!v) return failure("unknown_view");
      const a = v.actions.find((x) => x.name === action);
      if (!a) return failure("unknown_action");
      try {
        const task = a.prepare(input);
        if (!task.ok) return task;
        if (a.outward && beforeOutward && !(await beforeOutward())) return failure("action_failed");
        return ok(await task.value());
      } catch {
        return failure("action_failed");
      }
    },
  };
}
export const ClaimFailures: Failures<Record<"unknown" | "taken" | "wrong_tab", {}>> =
  defineFailures({ unknown: z.object({}), taken: z.object({}), wrong_tab: z.object({}) });
export type ClaimFailure = FailureOf<typeof ClaimFailures>;
export type ClaimResult = Result<void, ClaimFailure>;
export interface ClaimTransport {
  claim(id: string, tabId: string): Promise<ClaimResult>;
  answer(id: string, tabId: string, a: UiAnswer): Promise<ClaimResult>;
}
export interface ClaimerOptions {
  subscribe(cb: (r: LogRow) => void): Cancel;
  pending(): Promise<readonly UiEventBody[]>;
  tabId: string;
  registry: ViewRegistry;
  highlighter: Highlighter;
  navigate(path: string): void;
  transport: ClaimTransport;
  route(): string;
  onError?(error: unknown): void;
}

export const inputs: Readonly<Record<(typeof CLIENT_TOOL_NAMES)[number], z.ZodType<Json>>> = {
  describe_view: z.strictObject({}),
  run_view_action: z.strictObject({ view: id, action: id, input: z.json() }),
  highlight: z.strictObject({
    view: id,
    element: id,
    ms: z.number().int().positive().max(60000).exactOptional(),
  }),
  navigate: z.strictObject({ path: z.string().regex(/^\/(?!\/)[^\\\p{Cc}]*$/u) }),
};
async function execute(
  o: ClaimerOptions,
  r: UiRequest,
  ack: () => Promise<boolean>,
): Promise<UiAnswer> {
  const name = CLIENT_TOOL_NAMES.find((n) => n === r.tool);
  if (!name) return failure("unknown_action");
  const parsed = inputs[name].safeParse(r.input);
  if (!parsed.success) return failure("invalid_input");
  const i = parsed.data;
  if (!i || typeof i !== "object" || Array.isArray(i)) return failure("invalid_input");
  if (name === "describe_view") return ok(o.registry.snapshot(o.route()));
  if (typeof i.path === "string") {
    if (await ack()) o.navigate(i.path);
    return ok(null);
  }
  if (typeof i.view !== "string") return failure("invalid_input");
  if (typeof i.action === "string") return o.registry.run(i.view, i.action, i.input ?? null, ack);
  if (typeof i.element !== "string") return failure("invalid_input");
  const anchor = o.registry.target(i.view, i.element);
  if (!anchor) return failure("unknown_view");
  o.highlighter.scrollTo(anchor);
  o.highlighter.highlight(anchor, typeof i.ms === "number" ? i.ms : 1500);
  return ok(null);
}
export function createClaimer(o: ClaimerOptions): { dispose(): void } {
  let closed = false;
  const queued = new Set<string>();
  async function handle(r: UiRequest) {
    const t = o.transport;
    if (closed || !(await t.claim(r.id, o.tabId)).ok || closed) return;
    let answered = false;
    async function ack() {
      if (closed) return false;
      answered = true;
      return (await t.answer(r.id, o.tabId, ok(null))).ok && !closed;
    }
    const result = await execute(o, r, ack).catch(() => failure("action_failed"));
    if (!answered && !closed) await t.answer(r.id, o.tabId, result);
  }
  // Subscribe before fetching the backlog, then drain older requests first.
  let lane = Promise.resolve()
    .then(() => o.pending())
    .then(async (rows) => {
      for (const r of rows)
        if (r.type === "ui.request" && (!r.tabId || r.tabId === o.tabId)) {
          queued.delete(r.id);
          await handle(r).catch((e) => o.onError?.(e));
        }
    })
    .catch((e) => o.onError?.(e));
  const cancel = o.subscribe((row) => {
    const p = requestSchema.safeParse(row.body);
    if (!p.success || row.v !== uiEventTypes.version || closed) return;
    const r = p.data;
    if ((r.tabId && r.tabId !== o.tabId) || queued.has(r.id)) return;
    queued.add(r.id);
    lane = lane
      .then(async () => {
        if (queued.delete(r.id)) await handle(r);
      })
      .catch((e) => o.onError?.(e));
  });
  return {
    dispose() {
      closed = true;
      cancel();
      queued.clear();
    },
  };
}
