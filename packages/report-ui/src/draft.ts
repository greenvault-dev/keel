import { type Cancel, type IdSource, jsonEqual } from "@keel-kit/base";
import {
  applyDocument,
  type DocumentCommand,
  type DocumentFailure,
  type DocumentOperation,
  type DocumentState,
  type DocumentStore,
  editingSuggestion,
  mapComment,
  newOperation,
  proposeEdit,
  type Report,
  reconcile,
} from "@keel-kit/documents";
import { visibleReport } from "./projection.ts";
import { movedReturns } from "./steps.ts";

type Failure = DocumentFailure["kind"];
type Input = Extract<DocumentCommand, { kind: "edit" | "suggest" }>;
function typing(change: DocumentCommand): change is Input {
  return change.kind === "edit" || change.kind === "suggest";
}

const returning = (change: DocumentCommand) => "returns" in change;

/** The text a checkpoint was typed over. */
function typedOver(state: DocumentState, kind: Input["kind"]) {
  return visibleReport(state, { pane: "report", mode: kind === "edit" ? "editing" : "reviewing" });
}

export type Hold = (reason: string) => Cancel;
export interface DraftSnapshot {
  state?: DocumentState;
  remote?: DocumentState;
  local?: Report;
  rejectedInput?: Report;
  updated: boolean;
  pending: boolean;
  /** A save or a decision is under way. Typing is kept and applied after it. Other commands wait. */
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
  /** The same typing on top of a newer document. Undefined when both changed the same place. */
  function retype(change: Input, was: DocumentState, state: DocumentState): Input | undefined {
    const { report, overlap } = reconcile(
      typedOver(was, change.kind),
      change.report,
      typedOver(state, change.kind),
    );
    if (overlap) return undefined;
    const { mappings, ...input } = change;
    const known = new Map(state.comments.map((c) => [c.id, c.range]));
    const next: Input = {
      ...input,
      report,
      // Keep where the author's edit put a comment. A comment that moved meanwhile is mapped anew.
      ...(mappings && {
        mappings: mappings.flatMap(({ id: comment, range }) => {
          const before = was.comments.find((c) => c.id === comment);
          if (!before || !known.has(comment) || !jsonEqual(known.get(comment), before.range))
            return [];
          const kept = range && mapComment(change.report, report, range);
          return range && !kept ? [] : [{ id: comment, range: kept }];
        }),
      }),
    };
    if (next.kind === "edit" && next.returns)
      next.returns = movedReturns(next.returns, change.report, report);
    if (next.kind === "suggest" && !editingSuggestion(state)) {
      const { id: used } = next;
      // Typing that continues a suggestion decided meanwhile starts the next one.
      if (state.changes.some((c) => c.id === used)) next.id = ids.next();
    }
    return next;
  }
  /** Put what waits on top of a newer document, and return that document with the waiting text.
   * Undefined when the author has to look first. */
  function rebase(newest: DocumentState): DocumentState | undefined {
    let state = newest,
      shown = newest;
    const moved: Write[] = [];
    for (const w of writes) {
      const change = w.operation.command;
      // Saving means the same on a newer draft. A decision was made on the text it was shown with.
      const next = typing(change) ? retype(change, w.before, state) : change;
      if (!next || (!typing(next) && next.kind !== "save")) return undefined;
      const operation = newOperation(state, next, ids);
      const applied = applyDocument(state, operation);
      // A save is shown only once it is stored.
      const visible = typing(next) && applyDocument(shown, newOperation(shown, next, ids));
      if (!applied.ok || (visible && !visible.ok)) return undefined;
      moved.push({ ...w, before: state, operation });
      state = applied.value;
      if (visible) shown = visible.value;
    }
    writes.splice(0, writes.length, ...moved);
    return shown;
  }
  function stop(failure: Failure, remote?: DocumentState) {
    for (const write of writes) write.settle(false);
    publish(snapshot.state, failure, remote);
  }
  async function drain() {
    if (running) return;
    running = true;
    try {
      while (writes[0]) {
        const { operation, settle } = writes[0];
        const result = await store.apply(operation).catch(() => null);
        const decision = !typing(operation.command);
        if (!result?.ok) {
          const failure = result?.error.kind ?? "offline";
          const other = failure === "conflict" ? await store.load(id).catch(() => null) : null;
          const remote = other?.ok && other.value.id === id ? other.value : undefined;
          const newer =
            remote && confirmed && !rejected && remote.generation > confirmed.generation
              ? remote
              : undefined;
          let rebased = newer && rebase(newer);
          // A refused decision is over. The text typed behind it still has to be stored.
          const dropped = !rebased && decision && writes.length > 1 && failure !== "offline";
          if (dropped) {
            writes.shift();
            settle(false);
            rebased = newer && rebase(newer);
          }
          if (newer && rebased) {
            if (dropped || !jsonEqual(newer.draft, confirmed?.draft)) updated = true;
            confirmed = newer;
            publish(rebased);
            continue;
          }
          // A definitive refusal has its own durable receipt. Only ambiguous
          // transport failures need an exact replay of the operation ID.
          if (
            (failure === "forbidden" || failure === "invalid") &&
            writes[0]?.operation === operation
          )
            writes[0].operation = { ...operation, id: ids.next() };
          stop(failure, remote);
          return;
        }
        writes.shift();
        settle(true);
        if (decision && writes.length) {
          const state = rebase(result.value);
          if (!state) {
            stop("conflict", result.value);
            return;
          }
          confirmed = result.value;
          publish(state);
          continue;
        }
        confirmed = result.value;
        publish(writes.length ? snapshot.state : confirmed, rejected ? "invalid" : undefined);
      }
    } finally {
      running = false;
      if (stale && !writes.length && !rejected) {
        stale = false;
        void load();
      }
    }
  }
  function command(given: DocumentCommand, local?: Report) {
    const { state, failure, remote } = snapshot;
    if (!state || (!typing(given) && (snapshot.deciding || failure))) return Promise.resolve(false);
    // A failed decision was never projected. Continued typing supersedes that decision.
    // If its acknowledgement was lost, the stale generation forces comparison on retry.
    if (failure && !running && writes.length && !typing(writes.at(-1)!.operation.command))
      writes.pop();
    // A sent operation is immutable until acknowledged. The unsent trailing
    // checkpoint can absorb further typing in the same mode.
    const last = writes.at(-1);
    // Taking typing back is a step of its own. Joined with others, the places in the text would not be found again.
    const coalesce =
      writes.length > 1 &&
      last &&
      typing(given) &&
      last.operation.command.kind === given.kind &&
      !returning(last.operation.command) &&
      !returning(given);
    const before = coalesce ? last.before : state;
    // The checkpoint may have emptied the suggestion that this one then goes on with.
    const active = coalesce ? editingSuggestion(before) : undefined;
    const change = active && given.kind === "suggest" ? { ...given, id: active.id } : given;
    const operation = newOperation(before, change, ids);
    const next = applyDocument(before, operation);
    if (!next.ok) {
      // Only typing is held for another try. A decision that does not fit the draft was never sent.
      if (typing(change)) {
        rejected = change;
        publish(state, next.error.kind, remote);
      }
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
