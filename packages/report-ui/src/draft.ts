import { type Cancel, type IdSource, jsonEqual } from "@keel-kit/base";
import {
  applyDocument,
  type DocumentCommand,
  type DocumentFailure,
  type DocumentOperation,
  type DocumentState,
  type DocumentStore,
  editingSuggestion,
  newOperation,
  proposeEdit,
  type Report,
} from "@keel-kit/documents";

import { reconcile } from "./reconcile.ts";

type Failure = DocumentFailure["kind"];
type Input = Extract<DocumentCommand, { kind: "edit" | "suggest" }>;
function typing(change: DocumentCommand): change is Input {
  return change.kind === "edit" || change.kind === "suggest";
}

export type Hold = (reason: string) => Cancel;
export interface DraftSnapshot {
  state?: DocumentState;
  remote?: DocumentState;
  local?: Report;
  rejectedInput?: Report;
  updated: boolean;
  pending: boolean;
  deciding: boolean;
  failure?: Failure;
}
export interface Draft {
  subscribe(this: void, cb: () => void): Cancel;
  get(this: void): DraftSnapshot;
  load(): Promise<void>;
  command(this: void, change: DocumentCommand): Promise<boolean>;
  retry(this: void): void;
  choose(side: "local" | "remote", proposalTitle?: string): void;
  dismissUpdate(this: void): void;
}

interface Write {
  operation: DocumentOperation;
  local?: Report;
  before: DocumentState;
  settle(this: void, value: boolean): void;
}

/** One writer per document, shared by every route in the current principal's binding. */
export function createDraft(id: string, store: DocumentStore, ids: IdSource, hold?: Hold): Draft {
  let snapshot: DraftSnapshot = { pending: false, deciding: false, updated: false };
  const listeners = new Set<() => void>();
  const writes: Write[] = [];
  let running = false,
    stale = false,
    updated = false,
    epoch = 0;
  let release: Cancel | undefined;
  let confirmed: DocumentState | undefined;
  let rejected: Input | undefined;
  function publish(state: DocumentState | undefined, failure?: Failure, remote?: DocumentState) {
    const pending = writes.length > 0 || !!rejected;
    if (pending) release ??= hold?.("document:" + id);
    else {
      release?.();
      release = undefined;
    }
    const last = rejected ?? writes.findLast((w) => typing(w.operation.command))?.operation.command;
    const input = last && typing(last) ? last.report : writes.at(-1)?.local;
    const local =
      remote && confirmed && input ? reconcile(confirmed.draft, input, remote.draft).report : input;
    snapshot = {
      ...(state && { state }),
      ...(failure && { failure }),
      ...(remote && { remote, ...(local && { local }) }),
      ...(rejected && { rejectedInput: rejected.report }),
      pending,
      updated,
      deciding: !failure && writes.some((w) => !typing(w.operation.command)),
    };
    for (const cb of listeners) cb();
  }
  async function load() {
    updated = false;
    if (writes.length || rejected) {
      if (snapshot.updated) publish(snapshot.state, snapshot.failure, snapshot.remote);
      stale = true;
      return;
    }
    const token = ++epoch;
    const result = await store.load(id).catch(() => null);
    if (token !== epoch) return;
    if (!result?.ok || result.value.id !== id) {
      const error = result && !result.ok ? result.error.kind : "offline";
      if (error === "forbidden" || error === "unavailable") confirmed = undefined;
      publish(confirmed, error);
      return;
    }
    if (
      confirmed &&
      (!jsonEqual(confirmed.draft, result.value.draft) ||
        !jsonEqual(editingSuggestion(confirmed), editingSuggestion(result.value)))
    )
      updated = true;
    confirmed = result.value;
    publish(confirmed);
  }
  // An incoming proposal may advance the generation without touching the author's text.
  function reissue(remote: DocumentState) {
    if (
      !confirmed ||
      rejected ||
      remote.head !== confirmed.head ||
      remote.generation <= confirmed.generation ||
      !writes.every((w) => typing(w.operation.command)) ||
      !jsonEqual(remote.draft, confirmed.draft) ||
      !jsonEqual(remote.comments, confirmed.comments) ||
      !jsonEqual(editingSuggestion(remote), editingSuggestion(confirmed))
    )
      return false;
    let state = remote;
    const reissued: Write[] = [];
    for (const w of writes) {
      const next = newOperation(state, w.operation.command, ids);
      const applied = applyDocument(state, next);
      if (!applied.ok) return false;
      reissued.push({ ...w, before: state, operation: next });
      state = applied.value;
    }
    confirmed = remote;
    writes.splice(0, writes.length, ...reissued);
    publish(state);
    return true;
  }
  async function drain() {
    if (running) return;
    running = true;
    try {
      while (writes[0]) {
        const { operation, settle } = writes[0];
        const result = await store.apply(operation).catch(() => null);
        if (!result?.ok) {
          const failure = result?.error.kind ?? "offline";
          const other = failure === "conflict" ? await store.load(id).catch(() => null) : null;
          const remote = other?.ok && other.value.id === id ? other.value : undefined;
          if (remote && reissue(remote)) continue;
          // A definitive refusal has its own durable receipt. Only ambiguous
          // transport failures need an exact replay of the operation ID.
          if (failure === "forbidden" || failure === "invalid")
            writes[0].operation = { ...operation, id: ids.next() };
          for (const write of writes) write.settle(false);
          publish(snapshot.state, failure, remote);
          return;
        }
        confirmed = result.value;
        writes.shift();
        settle(true);
        publish(
          writes.length && typing(operation.command) ? snapshot.state : confirmed,
          rejected ? "invalid" : undefined,
        );
      }
    } finally {
      running = false;
      if (stale && !writes.length && !rejected) {
        stale = false;
        void load();
      }
    }
  }
  function command(change: DocumentCommand, local?: Report) {
    const { state, failure, remote } = snapshot;
    if (!state || snapshot.deciding || (failure && !typing(change))) return Promise.resolve(false);
    // A failed decision was never projected. Continued typing supersedes that decision.
    // If its acknowledgement was lost, the stale generation forces comparison on retry.
    if (failure && !running && writes.length && !typing(writes.at(-1)!.operation.command))
      writes.pop();
    // A sent operation is immutable until acknowledged. The unsent trailing
    // checkpoint can absorb further typing in the same mode.
    const last = writes.at(-1);
    const coalesce =
      writes.length > 1 && last && typing(change) && last.operation.command.kind === change.kind;
    const before = coalesce ? last.before : state;
    const operation = newOperation(before, change, ids);
    const next = applyDocument(before, operation);
    if (!next.ok) {
      if (typing(change)) rejected = change;
      publish(state, next.error.kind, remote);
      return Promise.resolve(false);
    }
    ++epoch;
    rejected = undefined;
    const done = Promise.withResolvers<boolean>();
    if (coalesce) writes.pop()?.settle(false);
    writes.push({ before, operation, settle: done.resolve, ...(local && { local }) });
    publish(typing(change) ? next.value : state, failure, remote);
    if (failure) done.resolve(false);
    else void drain();
    return done.promise;
  }
  return {
    subscribe(cb) {
      listeners.add(cb);
      return () => listeners.delete(cb);
    },
    get: () => snapshot,
    load,
    command,
    dismissUpdate() {
      updated = false;
      publish(snapshot.state, snapshot.failure, snapshot.remote);
    },
    retry() {
      if (snapshot.remote) return;
      if (rejected) {
        // Recompute anchors from the stored document if editor mappings were rejected.
        const { mappings: _, ...input } = rejected;
        void command(input);
        if (rejected) return;
      }
      if (writes.length) {
        publish(snapshot.state);
        void drain();
      } else void load();
    },
    choose(side, proposalTitle) {
      const { remote, local } = snapshot;
      if (!remote || running) return;
      let proposal: DocumentCommand | undefined;
      if (side === "local") {
        if (!local) return;
        const last = writes.at(-1)?.operation.command;
        const title = last?.kind === "suggest" ? last.title : (proposalTitle ?? remote.title);
        const changeId = ids.next();
        // Keep both drafts intact. If another manual suggestion is active, create
        // a separate decidable proposal rather than replacing that suggestion.
        proposal =
          editingSuggestion(remote) || last?.kind !== "suggest"
            ? { kind: "propose", change: proposeEdit(remote, changeId, title, local) }
            : { kind: "suggest", id: changeId, title, report: local };
        if (!applyDocument(remote, newOperation(remote, proposal, ids)).ok) return;
      }
      confirmed = remote;
      rejected = undefined;
      writes.length = 0;
      publish(confirmed);
      if (proposal) void command(proposal, local);
      else if (stale) {
        stale = false;
        void load();
      }
    },
  };
}
