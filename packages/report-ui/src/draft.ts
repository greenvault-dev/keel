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
  type UnsavedDraft,
  type UnsavedStore,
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
  /** The decision acknowledged by this update, including an exact retry. */
  applied?: DocumentCommand;
  failure?: Failure;
}
export interface Draft {
  subscribe(this: void, cb: () => void): Cancel;
  get(this: void): DraftSnapshot;
  load(): Promise<void>;
  command(this: void, change: DocumentCommand): Promise<boolean>;
  retry(this: void): void;
  /** Stores what was typed and still waits, also after a failure. False means that some of it could not be stored. */
  stored(this: void): Promise<boolean>;
  choose(side: "local" | "remote", proposalTitle?: string): void;
  dismissUpdate(this: void): void;
}

interface Write {
  operation: DocumentOperation;
  /** The author's text that this suggests, after somebody else changed the same place. */
  local?: Report;
  before: DocumentState;
  settle(this: void, value: boolean): void;
}

/** One writer per document, shared by every route in the current principal's binding. */
export function createDraft(
  id: string,
  store: DocumentStore,
  ids: IdSource,
  hold?: Hold,
  unsaved?: UnsavedStore,
): Draft {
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
  /** Whether text of this draft lies in `unsaved`. */
  let isKept = false;
  /** The author's words, as typed or as a suggestion made of them. They wait until they are stored or discarded. */
  const isText = ({ operation, local }: Write) => !!local || typing(operation.command);
  const holdsText = () => !!rejected || writes.some(isText);
  /** Text that could not be stored outlives this page. Without a document it is not known whether it may. */
  function keep(failure?: Failure) {
    if (!unsaved || !confirmed) return;
    if (!holdsText()) {
      if (isKept) unsaved.save(id, null);
      isKept = false;
    } else if (isKept || failure || writes.some((w) => w.local)) {
      isKept = true;
      unsaved.save(id, {
        state: confirmed,
        writes: writes
          .filter(isText)
          .map(({ operation, local }) => ({ operation, ...(local && { local }) })),
        ...(rejected && { rejected }),
      });
    }
  }
  /** Takes up the text that an earlier page could not store, on the document it was written for. */
  function restore({ state, writes: waiting, rejected: refused }: UnsavedDraft) {
    let shown = state;
    confirmed = state;
    rejected = refused && typing(refused) ? refused : undefined;
    for (const { operation: sent, local } of waiting) {
      let operation = sent;
      let next = applyDocument(shown, operation);
      if (!next.ok) {
        // A save or a decision ahead of it is not repeated.
        operation = newOperation(shown, sent.command, ids);
        next = applyDocument(shown, operation);
      }
      if (next.ok) {
        writes.push({ before: shown, operation, settle() {}, ...(local && { local }) });
        shown = next.value;
      } else if (typing(sent.command)) rejected = sent.command;
    }
    isKept = true;
    return shown;
  }
  function publish(
    state: DocumentState | undefined,
    failure?: Failure,
    remote?: DocumentState,
    applied?: DocumentCommand,
  ) {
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
      ...(applied && { applied }),
      ...(failure && { failure }),
      ...(remote && { remote, ...(local && { local }) }),
      ...(rejected && { rejectedInput: rejected.report }),
      pending,
      updated,
      deciding: !failure && writes.some((w) => !typing(w.operation.command)),
    };
    keep(failure);
    for (const cb of listeners) cb();
  }
  async function load() {
    updated = false;
    if (writes.length || rejected) {
      if (snapshot.updated) publish(snapshot.state, snapshot.failure, snapshot.remote);
      stale = true;
      // Somebody heard of the document again, so the way to it may be open again.
      const { failure, remote } = snapshot;
      if (failure === "offline" || (failure === "conflict" && !remote)) retry();
      else if (remote) {
        // The author compares with the document as it is now.
        const token = ++epoch;
        const result = await store.load(id).catch(() => null);
        const { remote: compared } = snapshot;
        if (token === epoch && result?.ok && result.value.id === id && compared)
          if (result.value.generation > compared.generation)
            publish(snapshot.state, snapshot.failure, result.value);
      }
      return;
    }
    const token = ++epoch;
    const [result, left] = await Promise.all([
      store.load(id).catch(() => null),
      confirmed ? undefined : unsaved?.load(id).catch(() => undefined),
    ]);
    if (token !== epoch) return;
    if (left && left.state.id === id && (!result || result.ok || result.error.kind === "offline")) {
      const state = restore(left);
      if (holdsText()) {
        publish(state, !result?.ok ? "offline" : writes.length ? undefined : "invalid");
        if (result?.ok) await drain();
        return;
      }
      confirmed = undefined;
    }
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
  /** The author's text as a suggestion for this document. Another suggestion of the author stays, and this one is
   * decided apart from it. */
  function suggestion(
    state: DocumentState,
    was: DocumentCommand,
    local: Report,
    name?: string,
  ): DocumentCommand {
    const change = ids.next();
    const title =
      (was.kind === "suggest" ? was.title : undefined) ||
      (was.kind === "propose" ? was.change.groups[0]?.title : undefined) ||
      (name ?? state.title);
    return editingSuggestion(state) || was.kind !== "suggest"
      ? { kind: "propose", change: proposeEdit(state, change, title, local) }
      : { kind: "suggest", id: change, title, report: local };
  }
  /** Put what waits on top of a newer document, and return that document with the waiting text.
   * Undefined when the author has to look first. */
  function rebase(newest: DocumentState): DocumentState | undefined {
    let state = newest,
      shown = newest;
    const moved: Write[] = [];
    const there: Write[] = [];
    for (const w of writes) {
      const change = w.operation.command;
      if (w.local) {
        // The author chose to suggest this text. Where both changed a place again, it is still what is suggested.
        const { report: local } = reconcile(w.before.draft, w.local, state.draft);
        if (jsonEqual(local, state.draft)) {
          there.push(w);
          continue;
        }
        const operation = newOperation(state, suggestion(state, change, local), ids);
        const applied = applyDocument(state, operation);
        if (!applied.ok) return undefined;
        moved.push({ ...w, before: state, operation, local });
        // No save can wait ahead of it, so what is shown is the same.
        state = shown = applied.value;
        continue;
      }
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
    for (const w of there) w.settle(true);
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
          // The author looks at the present document before refused text is tried again or discarded. The refusal may
          // also come from a newer one.
          const looks = failure === "conflict" || (failure !== "offline" && holdsText());
          const other = looks ? await store.load(id).catch(() => null) : null;
          const remote = other?.ok && other.value.id === id ? other.value : undefined;
          const ahead = remote && confirmed && remote.generation > confirmed.generation;
          const newer = ahead && !rejected && failure !== "forbidden" ? remote : undefined;
          let rebased = newer && rebase(newer);
          // A refused decision is over. The text typed behind it still has to be stored.
          const dropped =
            !rebased && !isText(writes[0]) && writes.length > 1 && failure !== "offline";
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
          stop(ahead && failure === "invalid" ? "conflict" : failure, remote);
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
          publish(state, undefined, undefined, operation.command);
          continue;
        }
        confirmed = result.value;
        publish(
          writes.length ? snapshot.state : confirmed,
          rejected ? "invalid" : undefined,
          undefined,
          decision ? operation.command : undefined,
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
  function command(given: DocumentCommand, local?: Report) {
    const { state, failure, remote } = snapshot;
    if (!state || (!typing(given) && (snapshot.deciding || failure))) return Promise.resolve(false);
    // A failed decision was never projected. Continued typing supersedes that decision.
    // If its acknowledgement was lost, the stale generation forces comparison on retry.
    // Text that was suggested stays, and what is typed now goes behind it.
    const waiting = writes.at(-1);
    if (failure && !running && waiting && !isText(waiting)) writes.pop();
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
    publish(local || typing(change) ? next.value : state, failure, remote);
    if (failure) done.resolve(false);
    else void drain();
    return done.promise;
  }
  function retry() {
    if (snapshot.failure === "conflict" && snapshot.remote) return;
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
    retry,
    async stored() {
      if (snapshot.pending && snapshot.failure) retry();
      while (snapshot.pending && !snapshot.failure) {
        const next = Promise.withResolvers<void>();
        listeners.add(next.resolve);
        await next.promise;
        listeners.delete(next.resolve);
      }
      return !snapshot.pending;
    },
    choose(side, proposalTitle) {
      const { remote, local } = snapshot;
      if (!remote || running) return;
      const last =
        rejected ?? writes.findLast(({ operation: o }) => typing(o.command))?.operation.command;
      const was = last ?? writes.at(-1)?.operation.command;
      // The choice is about the text that was shown. A suggestion that waits ahead of it stays.
      const ahead = writes.filter((w) => w.local && w.operation.command !== was);
      const chosen = side === "local" ? local : undefined;
      if (side === "local" && !chosen) return;
      const before = { confirmed, rejected, writes: [...writes] };
      confirmed = remote;
      rejected = undefined;
      writes.splice(0, writes.length, ...ahead);
      const state = rebase(remote);
      // Where the document reads like the author's text by now, there is nothing left to suggest.
      const proposal =
        state && was && chosen && !jsonEqual(chosen, state.draft)
          ? suggestion(state, was, chosen, proposalTitle)
          : undefined;
      if (!state || (proposal && !applyDocument(state, newOperation(state, proposal, ids)).ok)) {
        ({ confirmed, rejected } = before);
        writes.splice(0, writes.length, ...before.writes);
        publish(snapshot.state, "invalid", remote);
        return;
      }
      publish(state);
      if (proposal) void command(proposal, chosen);
      else if (writes.length) void drain();
      else if (stale) {
        stale = false;
        void load();
      }
    },
  };
}
