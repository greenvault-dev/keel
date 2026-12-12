// The one way to write to a scope: route bodies to writes and ephemerals, and let other writers to the
// same scope flush first.
import type { Cancel } from "@keel-kit/base";
import type { EventLog } from "./hub.ts";
import type { TypedBody, Write, WriteOptions, WriteOutcome } from "./types.ts";

export type SinkOp<B> = Write<B> | { op: "publish"; body: B };

export interface Sink<B extends TypedBody = TypedBody> {
  readonly scope: string;
  /** Routes the bodies and lands their writes as one batch. */
  write(bodies: readonly B[], o?: WriteOptions): Promise<WriteOutcome<B>>;
  /** Runs the other sinks' beforeWrite hooks for this scope; call it before a transactional write. */
  prepare(): Promise<void>;
  /** Fans out a transactional write after its commit. */
  announce(o: WriteOutcome<B>): void;
  /**
   * Runs hook before any write another sink starts on this scope; never before this sink's own. A write
   * that starts while the hook runs waits for that run and then runs it again. The hook writes through
   * this sink: its writes belong to the flush and do not wait for it.
   */
  beforeWrite(hook: () => Promise<void>): Cancel;
}

export interface SinkOptions<B> {
  /** Maps a body to its ops. Default: one append. */
  route?(b: B): readonly SinkOp<B>[];
}

/** One sink's identity, and how many of its hooks are running right now. */
interface Owner {
  flushing: number;
}

interface Hook {
  readonly owner: Owner;
  readonly run: () => Promise<void>;
  /** The run in flight, if any. */
  inFlight: Promise<void> | undefined;
}

/** The hooks of every sink, per log and scope, so sinks made apart still see each other. */
const hooksByLog = new WeakMap<object, Map<string, Set<Hook>>>();

function addHook(log: object, scope: string, hook: Hook): Cancel {
  let byScope = hooksByLog.get(log);
  if (byScope === undefined) {
    byScope = new Map();
    hooksByLog.set(log, byScope);
  }
  let hooks = byScope.get(scope);
  if (hooks === undefined) {
    hooks = new Set();
    byScope.set(scope, hooks);
  }
  hooks.add(hook);
  const held = hooks;
  const scopes = byScope;
  return () => {
    held.delete(hook);
    // An emptied scope leaves nothing behind, so a long-lived log does not grow with every scope.
    if (held.size === 0 && scopes.get(scope) === held) scopes.delete(scope);
  };
}

/** Starts one run of a hook; its owner counts as flushing until the run settles. */
async function runHook(hook: Hook): Promise<void> {
  hook.owner.flushing += 1;
  const run = Promise.resolve().then(() => hook.run());
  hook.inFlight = run;
  try {
    await run;
  } finally {
    if (hook.inFlight === run) hook.inFlight = undefined;
    hook.owner.flushing -= 1;
  }
}

const ignore = (): void => {};

/**
 * The sink returns the log's outcome as its own: the changes carry the bodies this sink routed, and
 * tombstones, which the body type parameter does not name.
 */
function asOwn<B extends TypedBody>(o: WriteOutcome): WriteOutcome<B> {
  const out: unknown = o;
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the bodies are the ones this sink routed
  return out as WriteOutcome<B>;
}

/**
 * Creates a writer for one scope. Sinks of different body types share one EventLog. A publish
 * routed before the call's first write goes out first; every other publish goes out after the batch
 * landed, in route order, and not at all for a duplicate batch or a gone scope.
 */
export function createSink<B extends TypedBody>(
  log: EventLog,
  scope: string,
  o?: SinkOptions<B>,
): Sink<B> {
  const owner: Owner = { flushing: 0 };
  const route = (b: B): readonly SinkOp<B>[] =>
    o?.route === undefined ? [{ op: "append", body: b }] : o.route(b);

  /**
   * Runs every other sink's hook for the scope. A write from inside a flush (this sink's own hook is
   * running) skips hooks already in flight, which are further up its own chain. Any other write waits
   * for a hook in flight and then runs it once more, so the hook's whole run starts after this write did.
   */
  const prepare = async (): Promise<void> => {
    const hooks = hooksByLog.get(log)?.get(scope);
    if (hooks === undefined) return;
    for (const hook of Array.from(hooks)) {
      if (hook.owner === owner) continue;
      if (owner.flushing > 0) {
        if (hook.inFlight === undefined) await runHook(hook);
        continue;
      }
      while (hook.inFlight !== undefined) await hook.inFlight.catch(ignore);
      await runHook(hook);
    }
  };

  return {
    scope,
    async write(bodies, wo) {
      const before: B[] = [];
      const after: B[] = [];
      const writes: Write<B>[] = [];
      for (const body of bodies)
        for (const op of route(body)) {
          if (op.op === "publish") (writes.length === 0 ? before : after).push(op.body);
          else writes.push(op);
        }
      await prepare();
      for (const body of before) log.publish(scope, body);
      let outcome: WriteOutcome;
      if (writes.length > 0) outcome = await log.write(scope, writes, wo);
      else {
        const head = await log.head(scope);
        outcome = head.gone
          ? { status: "scope_gone" }
          : { status: "landed", from: head.seq, seqs: [], head, changes: [] };
      }
      if (outcome.status === "landed") for (const body of after) log.publish(scope, body);
      return asOwn<B>(outcome);
    },
    prepare,
    announce(outcome) {
      log.announce(scope, outcome);
    },
    beforeWrite(hook) {
      return addHook(log, scope, { owner, run: hook, inFlight: undefined });
    },
  };
}
