import type {
  AgentEventBody,
  DecidedBy,
  Decision,
  InprocTool,
  Settled,
} from "@keel-kit/agent-contract";
import type { PermissionPolicy } from "@keel-kit/agent-sessions";
import type { Clock, IdSource, Json } from "@keel-kit/base";
import type { EventTypeRegistry, Sink } from "@keel-kit/event-log";
export const PROPOSAL_STATUSES = [
  "open",
  "approved",
  "applying",
  "done",
  "partial",
  "interrupted",
  "uncertain",
  "abandoned",
  "rejected",
  "superseded",
  "expired",
  "cancelled",
] as const;
export interface Approval {
  readonly [brand]: true;
  proposalId: string;
  hash: string;
  origin: "approve" | "resume" | "consume";
  actor: string;
}
export interface ProposalRecord {
  id: string;
  key: string;
  kind: string;
  mode: "deferred" | "in_turn";
  requestKey?: string;
  payload: Json;
  edited?: Json;
  summary: Json;
  hash: string;
  status: ProposalStatus;
  version: number;
  progress?: Json;
  supersedes?: string;
  supersededBy?: string;
  expiresAt?: number;
  by?: DecidedBy;
  actor?: string;
  createdAt: number;
  updatedAt: number;
}
export type ProposalView = Omit<ProposalRecord, "payload" | "edited" | "version"> & {
  editable?: Json;
  edited: boolean;
}; // carries requestKey
export const ProposalStoreFailures: Failures<{ conflict: {}; missing: {} }> = defineFailures({
  conflict: z.object({}),
  missing: z.object({}),
});
export type ProposalStoreFailure = FailureOf<typeof ProposalStoreFailures>;
export interface ProposalStore {
  create(r: ProposalRecord): Promise<void>;
  get(id: string): Promise<ProposalRecord | undefined>;
  byRequestKey(key: string, requestKey: string): Promise<ProposalRecord | undefined>;
  list(q: { key?: string; status?: readonly ProposalStatus[] }): Promise<ProposalRecord[]>;
  replace(
    next: ProposalRecord,
    expectedVersion: number,
  ): Promise<Result<void, ProposalStoreFailure>>;
}
export type ApplyOutcome = {
  status: "done" | "partial" | "interrupted" | "uncertain";
  progress?: Json;
};
export interface KindSpec<P extends Json> {
  mode: "deferred" | "in_turn";
  schema: z.ZodType<P>;
  hashInput?(p: P): Json;
  editable?: boolean;
  ttlMs?: number;
  precheck?(p: P): Promise<"allow" | "needs_approval" | "refuse">;
  afterInterrupt?(progress?: Json): "resumable" | "uncertain";
  apply?(
    p: P,
    a: Approval,
    ctx: { progress(x: Json): Promise<void>; signal: AbortSignal },
  ): Promise<ApplyOutcome>;
}
export const GateFailures: Failures<{
  missing: {};
  wrong_status: {};
  stale_hash: {};
  tampered: {};
  expired: {};
  forbidden: {};
  conflict: {};
  invalid_payload: {};
  not_editable: {};
  needs_person: {};
  too_many_open: {};
  unknown_kind: {};
  refused_by_kind: {};
  request_gone: {};
}> = defineFailures({
  missing: z.object({}),
  wrong_status: z.object({}),
  stale_hash: z.object({}),
  tampered: z.object({}),
  expired: z.object({}),
  forbidden: z.object({}),
  conflict: z.object({}),
  invalid_payload: z.object({}),
  not_editable: z.object({}),
  needs_person: z.object({}),
  too_many_open: z.object({}),
  unknown_kind: z.object({}),
  refused_by_kind: z.object({}),
  request_gone: z.object({}),
});
export type GateFailure = FailureOf<typeof GateFailures>;
export type ProposalEventBody =
  | { type: "proposal.opened"; proposal: ProposalView }
  | { type: "proposal.progress"; id: string; progress: Json };
export interface GateOptions {
  store: ProposalStore;
  kinds: Readonly<Record<string, KindSpec<Json>>>;
  clock: Clock;
  ids: IdSource;
  maxOpenPerKey: number;
  canDecide(actor: string, p: ProposalView): boolean;
  sinkFor(key: string): Sink<ProposalEventBody>;
  respond(key: string, requestKey: string, d: Decision): Promise<Settled>; // bound to manager.ownerRespond(key, requestKey, d), never to dispatch
  onSettled?(p: ProposalView): Promise<void>;
  logger?: Logger;
}
export interface Gate {
  propose(i: {
    key: string;
    kind: string;
    payload: Json;
    summary: Json;
    supersedes?: string;
  }): Promise<Result<ProposalView, GateFailure>>;
  approve(
    id: string,
    postedHash: string,
    actor: string,
    o?: { edited?: Json },
  ): Promise<Result<{ proposal: ProposalView; run?: () => Promise<ProposalView> }, GateFailure>>;
  reject(id: string, actor: string, message?: string): Promise<Result<ProposalView, GateFailure>>;
  resolve(
    id: string,
    actor: string,
    how: "landed" | "abandoned",
  ): Promise<Result<ProposalView, GateFailure>>;
  policy(tools: Readonly<Record<string, string>>, otherwise: PermissionPolicy): PermissionPolicy;
  ownsRequest(key: string, requestKey: string): boolean; // passed to the agent-sessions manager
  consume(
    key: string,
    kind: string,
    payload: Json,
  ): Promise<Result<{ approval: Approval; settle(o: ApplyOutcome): Promise<void> }, GateFailure>>;
  observe(key: string, bodies: readonly AgentEventBody[]): Promise<void>;
  sweep(): Promise<number>;
  recover(): Promise<ProposalView[]>;
}

import { DecidedBySchema } from "@keel-kit/agent-contract";
import { createKeyedLane, jsonEqual, stableStringify } from "@keel-kit/base";
import { defineEventTypes } from "@keel-kit/event-log";
import type { Logger } from "@keel-kit/log";
import {
  defineFailures,
  err,
  type FailureOf,
  type Failures,
  invariant,
  ok,
  type Result,
} from "@keel-kit/result";
import { z } from "zod";
export type ProposalStatus = (typeof PROPOSAL_STATUSES)[number];
export const TRANSITIONS: { readonly [S in ProposalStatus]: readonly ProposalStatus[] } = {
  open: ["approved", "applying", "rejected", "superseded", "expired", "cancelled"],
  approved: ["applying", "expired"],
  applying: ["done", "partial", "interrupted", "uncertain", "cancelled", "expired", "rejected"],
  partial: ["applying", "rejected"],
  interrupted: ["applying", "rejected"],
  uncertain: ["done", "abandoned"],
  done: [],
  abandoned: [],
  rejected: [],
  expired: [],
  cancelled: [],
  superseded: [],
};
const brand: unique symbol = Symbol("approval");
const issued = new WeakSet<Approval>();
function mint(p: ProposalRecord, origin: Approval["origin"]): Approval {
  invariant(p.actor !== undefined, "missing actor");
  const token: Approval = { [brand]: true, proposalId: p.id, hash: p.hash, actor: p.actor, origin };
  issued.add(token);
  return Object.freeze(token);
}
export function approvalMatches(a: Approval, p: { id: string; hash: string }): boolean {
  return issued.has(a) && a.proposalId === p.id && a.hash === p.hash;
}
export function canonicalJson(v: Json): string {
  const text = stableStringify(v);
  invariant(text !== undefined && jsonEqual(JSON.parse(text), v), "invalid JSON");
  return text;
}
export async function hashPayload(kind: string, p: Json): Promise<string> {
  const bytes = new TextEncoder().encode(canonicalJson([kind, p]));
  return Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", bytes)), (b) =>
    b.toString(16).padStart(2, "0"),
  ).join("");
}
export function defineKind<P extends Json>(k: KindSpec<P>): KindSpec<Json> {
  invariant(
    k.ttlMs === undefined ||
      (k.mode === "deferred" && Number.isSafeInteger(k.ttlMs) && k.ttlMs > 0),
    "invalid lifetime",
  );
  return Object.freeze({ ...k });
}
const viewSchema = z.strictObject({
  id: z.string(),
  key: z.string(),
  kind: z.string(),
  mode: z.enum(["deferred", "in_turn"]),
  requestKey: z.string().optional(),
  summary: z.json(),
  hash: z.string(),
  status: z.enum(PROPOSAL_STATUSES),
  progress: z.json().optional(),
  supersedes: z.string().optional(),
  supersededBy: z.string().optional(),
  expiresAt: z.number().optional(),
  by: DecidedBySchema.optional(),
  actor: z.string().optional(),
  createdAt: z.number(),
  updatedAt: z.number(),
  editable: z.json().optional(),
  edited: z.boolean(),
});
export const proposalEventTypes: EventTypeRegistry = defineEventTypes<Record<string, z.ZodType>>({
  prefix: "proposal.",
  version: 1,
  types: {
    "proposal.opened": z.object({ type: z.literal("proposal.opened"), proposal: viewSchema }),
    "proposal.progress": z.object({
      type: z.literal("proposal.progress"),
      id: z.string(),
      progress: z.json(),
    }),
  },
});
function freeze(v: Json): Json {
  if (v && typeof v === "object") {
    for (const x of Object.values(v)) freeze(x);
    Object.freeze(v);
  }
  return v;
}
function fail(kind: GateFailure["kind"]): Result<never, GateFailure> {
  return err(GateFailures.make(kind, kind));
}
function effective(r: ProposalRecord) {
  return r.edited === undefined ? r.payload : r.edited;
}
function parse(k: KindSpec<Json>, input: Json) {
  const r = k.schema.safeParse(input);
  if (!r.success || !z.json().safeParse(r.data).success) return undefined;
  return freeze(structuredClone(r.data));
}
function digest(k: KindSpec<Json>, kind: string, p: Json) {
  return hashPayload(kind, k.hashInput ? k.hashInput(p) : p);
}
export function createGate(o: GateOptions): Gate {
  const { store, clock } = o,
    lane = createKeyedLane(),
    owned = new Set<string>();
  invariant(Number.isSafeInteger(o.maxOpenPerKey) && o.maxOpenPerKey > 0, "invalid proposal limit");
  const spec = (name: string) => (Object.hasOwn(o.kinds, name) ? o.kinds[name] : undefined);

  function view(r: ProposalRecord): ProposalView {
    const { payload: _payload, edited, version: _version, ...rest } = r;
    return structuredClone({
      ...rest,
      edited: edited !== undefined,
      ...(spec(r.kind)?.editable ? { editable: effective(r) } : {}),
    });
  }
  async function move(
    r: ProposalRecord,
    status: ProposalStatus,
    extra: Partial<ProposalRecord> = {},
  ) {
    invariant(
      TRANSITIONS[r.status].includes(status) || (status === "applying" && r.status === "applying"),
      "illegal proposal transition",
    );
    const next = { ...r, ...extra, status, version: r.version + 1, updatedAt: clock.now() };
    if (!(await store.replace(next, r.version)).ok) return undefined;
    if (status !== "applying" && status !== "approved") {
      if (r.requestKey !== undefined) owned.delete(pair(r.key, r.requestKey));
      await o.onSettled?.(view(next));
    }
    return next;
  }
  const stale = (r: ProposalRecord) => r.expiresAt !== undefined && clock.now() >= r.expiresAt;
  type Input = Parameters<Gate["propose"]>[0];
  function open(i: Input): Promise<Result<ProposalView, GateFailure>>;
  function open(i: Input, requestKey: string): Promise<Result<ProposalView, GateFailure> | "allow">;
  async function open(
    i: Parameters<Gate["propose"]>[0],
    requestKey?: string,
  ): Promise<Result<ProposalView, GateFailure> | "allow"> {
    const k = spec(i.kind);
    if (!k || k.mode !== (requestKey === undefined ? "deferred" : "in_turn"))
      return fail("unknown_kind");
    const payload = parse(k, i.payload);
    if (payload === undefined) return fail("invalid_payload");
    const summary = structuredClone(i.summary);
    const check = await k.precheck?.(payload);
    if (check === "refuse") return fail("refused_by_kind");
    if (requestKey !== undefined && check === "allow" && jsonEqual(payload, i.payload)) {
      return "allow";
    }
    const hash = await digest(k, i.kind, payload);
    return lane.run(i.key, async () => {
      const active = await store.list({ key: i.key, status: ["open"] });
      for (const r of active) if (stale(r)) await move(r, "expired");
      const previous =
        i.supersedes === undefined
          ? undefined
          : active.find(
              (r) =>
                r.id === i.supersedes && r.mode === "deferred" && r.kind === i.kind && !stale(r),
            );
      if (i.supersedes !== undefined && !previous) return fail("wrong_status");
      if (!previous && active.filter((r) => !stale(r)).length >= o.maxOpenPerKey)
        return fail("too_many_open");
      if (requestKey !== undefined && (await store.byRequestKey(i.key, requestKey)))
        return fail("conflict");
      const createdAt = clock.now(),
        id = o.ids.next();
      const r: ProposalRecord = {
        id,
        key: i.key,
        kind: i.kind,
        mode: k.mode,
        ...(requestKey !== undefined ? { requestKey } : {}),
        payload,
        summary,
        hash,
        status: "open",
        version: 1,
        createdAt,
        updatedAt: createdAt,
        ...(previous ? { supersedes: previous.id } : {}),
        ...(k.mode === "deferred" && k.ttlMs !== undefined
          ? { expiresAt: createdAt + k.ttlMs }
          : {}),
      };
      if (previous && !(await move(previous, "superseded", { supersededBy: id })))
        return fail("conflict");
      await store.create(r);
      if (requestKey !== undefined) owned.add(pair(i.key, requestKey));
      await o.sinkFor(i.key).write([{ type: "proposal.opened", proposal: view(r) }]);
      return ok(view(r));
    });
  }
  async function decide(
    id: string,
    actor: string,
    resolve = false,
  ): Promise<Result<ProposalRecord, GateFailure>> {
    const r = await store.get(id);
    if (!r) return fail("missing");
    if (!o.canDecide(actor, view(r))) return fail("forbidden");
    if (resolve) return r.status === "uncertain" ? ok(r) : fail("wrong_status");
    if (r.status === "uncertain") return fail("needs_person");
    if (r.mode === "in_turn" && r.status !== "open") return fail("request_gone");
    if (r.status === "expired") return fail("expired");
    if (!["open", "interrupted", "partial"].includes(r.status)) return fail("wrong_status");
    if (r.status === "open" && stale(r)) {
      await move(r, "expired");
      return fail("expired");
    }
    return ok(r);
  }
  async function answer(
    r: ProposalRecord,
    d: Decision,
  ): Promise<Result<ProposalView, GateFailure>> {
    invariant(r.requestKey !== undefined, "missing request");
    let settled: Settled;
    try {
      settled = await o.respond(r.key, r.requestKey, d);
    } catch {
      settled = { status: "error", message: "delivery unknown" };
    }
    const next = await move(
      r,
      settled.status === "ok"
        ? d.kind === "deny"
          ? "rejected"
          : "done"
        : settled.status === "error"
          ? "uncertain"
          : "cancelled",
    );
    return next && settled.status === "ok" ? ok(view(next)) : fail("request_gone");
  }
  function runner(start: ProposalRecord, k: KindSpec<Json>, p: Json, origin: Approval["origin"]) {
    let once: Promise<ProposalView> | undefined;
    async function execute() {
      const claim = await move(start, "applying");
      if (!claim) return view((await store.get(start.id)) ?? start);
      let current = claim;
      const controller = new AbortController();
      const progress = async (x: Json) => {
        const next = await move(current, "applying", { progress: structuredClone(x) });
        invariant(next, "progress lost ownership");
        current = next;
        await o
          .sinkFor(current.key)
          .write([{ type: "proposal.progress", id: current.id, progress: x }]);
      };
      let outcome: ApplyOutcome;
      try {
        invariant(typeof k.apply === "function", "missing applier");
        outcome = await k.apply(p, mint(start, origin), { progress, signal: controller.signal });
      } catch {
        o.logger?.warn("proposal.uncertain");
        outcome = { status: "uncertain" };
      } finally {
        controller.abort();
      }
      const status =
        outcome.status === "interrupted" &&
        k.afterInterrupt?.(outcome.progress ?? current.progress) !== "resumable"
          ? "uncertain"
          : outcome.status;
      const end = await move(
        current,
        status,
        outcome.progress === undefined ? {} : { progress: outcome.progress },
      );
      return view(end ?? (await store.get(current.id)) ?? current);
    }
    return () => (once ??= execute());
  }
  async function sweep() {
    let count = 0;
    for (const r of await store.list({ status: ["open", "approved"] }))
      if (stale(r) && (await move(r, "expired"))) count++;
    return count;
  }
  return {
    propose: (i) => open({ ...i }),
    async approve(id, postedHash, actor, options = {}) {
      const edit = structuredClone(options.edited);
      const result = await decide(id, actor);
      if (!result.ok) return result;
      const r = result.value,
        k = spec(r.kind);
      if (!k) return fail("unknown_kind");
      if (k.mode !== r.mode || r.id !== id || (r.status === "open" && r.edited !== undefined))
        return fail("tampered");
      if (postedHash !== r.hash) return fail("stale_hash");
      const original = parse(k, effective(r));
      if (
        original === undefined ||
        !jsonEqual(original, effective(r)) ||
        (await digest(k, r.kind, original)) !== r.hash
      )
        return fail("tampered");
      if (edit !== undefined && (!k.editable || r.status !== "open")) return fail("not_editable");
      const p = edit === undefined ? original : parse(k, edit);
      if (p === undefined) return fail("invalid_payload");
      if ((await k.precheck?.(p)) === "refuse") return fail("refused_by_kind");
      const hash = await digest(k, r.kind, p);
      if (r.status === "open" && stale(r)) return fail("expired");
      const next = await move(r, k.apply || r.mode === "in_turn" ? "applying" : "approved", {
        actor,
        by: "person",
        hash,
        ...(edit === undefined ? {} : { edited: p }),
      });
      if (!next) return fail("conflict");
      if (r.mode === "in_turn") {
        const a = await answer(next, { kind: "allow", scope: "once", updatedInput: p });
        return a.ok ? ok({ proposal: a.value }) : a;
      }
      return ok({
        proposal: view(next),
        ...(k.apply ? { run: runner(next, k, p, r.status === "open" ? "approve" : "resume") } : {}),
      });
    },
    async reject(id, actor, message = "Declined") {
      const result = await decide(id, actor);
      if (!result.ok) return result;
      const r = result.value;
      const next = await move(r, r.mode === "in_turn" ? "applying" : "rejected", {
        actor,
        by: "person",
      });
      if (!next) return fail("conflict");
      return r.mode === "in_turn" ? answer(next, { kind: "deny", message }) : ok(view(next));
    },
    async resolve(id, actor, how) {
      const result = await decide(id, actor, true);
      if (!result.ok) return result;
      const next = await move(result.value, how === "landed" ? "done" : "abandoned", {
        actor,
        by: "person",
      });
      return next ? ok(view(next)) : fail("conflict");
    },
    policy(tools, otherwise) {
      return async (req, ctx) => {
        if (!req.tool || !Object.hasOwn(tools, req.tool.name)) return otherwise(req, ctx);
        const kind = tools[req.tool.name];
        if (!kind || !req.offered.includes("allow_once") || !req.offered.includes("deny"))
          return { verdict: "deny", message: "Unsupported approval" };

        const r = await open(
          { key: ctx.key, kind, payload: req.tool.input, summary: { tool: req.tool.name } },
          req.requestKey,
        );
        return r === "allow"
          ? { verdict: "allow" }
          : r.ok
            ? { verdict: "ask" }
            : { verdict: "deny", message: r.error.kind };
      };
    },
    ownsRequest: (key, id) => owned.has(pair(key, id)),
    async consume(key, kind, input) {
      const k = spec(kind);
      if (!k || k.apply || k.mode !== "deferred") return fail("unknown_kind");
      const p = parse(k, input);
      if (p === undefined || !jsonEqual(p, input)) return fail("invalid_payload");
      if ((await k.precheck?.(p)) === "refuse") return fail("refused_by_kind");
      const hash = await digest(k, kind, p);
      for (const r of await store.list({ key, status: ["approved"] })) {
        if (r.kind !== kind || r.hash !== hash) continue;
        if (stale(r)) {
          await move(r, "expired");
          continue;
        }
        if (
          r.mode !== "deferred" ||
          r.actor === undefined ||
          !jsonEqual(effective(r), p) ||
          (await digest(k, kind, effective(r))) !== r.hash
        )
          return fail("tampered");
        const next = await move(r, "applying");
        if (!next) return fail("conflict");
        return ok({
          approval: mint(next, "consume"),
          async settle(outcome: ApplyOutcome) {
            await move(
              next,
              outcome.status === "interrupted" ? "uncertain" : outcome.status,
              outcome.progress === undefined ? {} : { progress: outcome.progress },
            );
          },
        });
      }
      return fail("missing");
    },
    async observe(key, bodies) {
      for (const b of bodies)
        if (b.type === "request_closed") {
          const r = await store.byRequestKey(key, b.requestKey);
          if (r && (r.status === "open" || (r.status === "applying" && b.how !== "answered")))
            await move(r, b.how === "answered" ? "cancelled" : b.how);
        }
    },
    sweep,
    async recover() {
      owned.clear();
      await sweep();
      const views: ProposalView[] = [];
      for (const r of await store.list({
        status: ["open", "applying", "partial", "interrupted", "uncertain", "approved"],
      })) {
        if (r.status === "open" && r.requestKey !== undefined) owned.add(pair(r.key, r.requestKey));
        const next =
          r.status === "applying"
            ? await move(
                r,
                r.mode === "deferred" && spec(r.kind)?.afterInterrupt?.(r.progress) === "resumable"
                  ? "interrupted"
                  : "uncertain",
              )
            : r;
        if (next) views.push(view(next));
      }
      return views;
    },
  };
}
export function proposalTool<P extends Json>(o: {
  name: string;
  description: string;
  inputSchema: Json;
  kind: string;
  gate: Gate;
  keyOf(ctx: { context?: Record<string, Json> }): string;
  toPayload(input: Json): P;
  summarize(p: P): Json;
  note: string;
}): InprocTool {
  return {
    name: o.name,
    description: o.description,
    inputSchema: o.inputSchema,
    async run(input, ctx) {
      const payload = o.toPayload(input);
      const r = await o.gate.propose({
        key: o.keyOf(ctx),
        kind: o.kind,
        payload,
        summary: o.summarize(payload),
      });
      return r.ok
        ? { content: { id: r.value.id, note: o.note } }
        : { isError: true, content: r.error.kind };
    },
  };
}
export function gatedTool(
  tool: InprocTool,
  o: { kind: string; gate: Gate; keyOf(ctx: { context?: Record<string, Json> }): string },
): InprocTool {
  return {
    ...tool,
    async run(input, ctx) {
      const data = structuredClone(input);
      const r = await o.gate.consume(o.keyOf(ctx), o.kind, data);
      if (!r.ok) return { content: r.error.kind, isError: true };
      try {
        const result = await tool.run(data, ctx);
        await r.value.settle({ status: result.isError ? "uncertain" : "done" });
        return result;
      } catch (e) {
        await r.value.settle({ status: "uncertain" });
        throw e;
      }
    },
  };
}

const pair = (key: string, id: string) => canonicalJson([key, id]);
