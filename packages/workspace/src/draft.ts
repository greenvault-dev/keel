import { type Cancel, type IdSource, jsonEqual } from "@keel-kit/base";
import {
  applyDocument,
  type DocumentCommand,
  type DocumentFailure,
  type DocumentOperation,
  type DocumentState,
  type DocumentStore,
  newOperation,
} from "@keel-kit/documents";
import type { ReloadHolds } from "@keel-kit/installable";

type Failure = DocumentFailure["kind"];
function typing(change: DocumentCommand) {
  return change.kind === "edit" || change.kind === "suggest";
}

export interface DraftSnapshot {
  state?: DocumentState;
  remote?: DocumentState;
  mayReplace?: boolean;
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
  choose(side: "local" | "remote"): void;
}

interface Write {
  operation: DocumentOperation;
  settle(this: void, value: boolean): void;
}

/** One writer per document, shared by every route in the current principal's workspace. */
export function createDraft(
  id: string,
  store: DocumentStore,
  ids: IdSource,
  holds: ReloadHolds,
): Draft {
  let snapshot: DraftSnapshot = { pending: false, deciding: false };
  const listeners = new Set<() => void>();
  const writes: Write[] = [];
  let running = false,
    stale = false,
    epoch = 0;
  let release: Cancel | undefined;
  let confirmed: DocumentState | undefined;
  function publish(state: DocumentState | undefined, failure?: Failure, remote?: DocumentState) {
    const pending = writes.length > 0;
    if (pending) release ??= holds.hold("document:" + id);
    else {
      release?.();
      release = undefined;
    }
    snapshot = {
      ...(state && { state }),
      ...(failure && { failure }),
      ...(remote && {
        remote,
        mayReplace: writes.some((w) => w.operation.command.kind === "edit"),
      }),
      pending,
      deciding: writes.some((w) => !typing(w.operation.command)),
    };
    for (const cb of listeners) cb();
  }
  async function load() {
    if (writes.length) {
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
    confirmed = result.value;
    publish(confirmed);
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
          // A proposal can advance the generation without touching the author's draft.
          // Reissue only text edits against an identical starting draft and annotations.
          if (
            remote &&
            confirmed &&
            remote.head === confirmed.head &&
            remote.generation > confirmed.generation &&
            writes.every((w) => typing(w.operation.command)) &&
            jsonEqual(remote.draft, confirmed.draft) &&
            jsonEqual(remote.comments, confirmed.comments) &&
            jsonEqual(
              remote.changes.filter((c) => c.manual),
              confirmed.changes.filter((c) => c.manual),
            )
          ) {
            confirmed = remote;
            let state = remote;
            const reissued: DocumentOperation[] = [];
            for (const w of writes) {
              const next = newOperation(state, w.operation.command, ids);
              const applied = applyDocument(state, next);
              if (!applied.ok) break;
              reissued.push(next);
              state = applied.value;
            }
            if (reissued.length === writes.length) {
              writes.forEach((w, i) => {
                w.operation = reissued[i]!;
              });
              publish(state);
              continue;
            }
          }
          for (const write of writes) write.settle(false);
          publish(snapshot.state, failure, remote);
          return;
        }
        confirmed = result.value;
        writes.shift();
        settle(true);
        publish(writes.length && typing(operation.command) ? snapshot.state : confirmed);
      }
    } finally {
      running = false;
      if (stale && !writes.length) {
        stale = false;
        void load();
      }
    }
  }
  function command(change: DocumentCommand) {
    const state = snapshot.state;
    if (!state || snapshot.deciding || snapshot.failure) return Promise.resolve(false);
    const operation = newOperation(state, change, ids);
    const next = applyDocument(state, operation);
    if (!next.ok) {
      publish(state, next.error.kind);
      return Promise.resolve(false);
    }
    ++epoch;
    const done = Promise.withResolvers<boolean>();
    writes.push({ operation, settle: done.resolve });
    publish(typing(change) ? next.value : state);
    void drain();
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
    retry() {
      if (writes.length) {
        publish(snapshot.state);
        void drain();
      } else void load();
    },
    choose(side) {
      if (
        !snapshot.remote ||
        !snapshot.state ||
        running ||
        (side === "local" && !snapshot.mayReplace)
      )
        return;
      const local = snapshot.state.draft;
      confirmed = snapshot.remote;
      writes.length = 0;
      publish(confirmed);
      if (side === "local") void command({ kind: "edit", report: local });
      else if (stale) {
        stale = false;
        void load();
      }
    },
  };
}
