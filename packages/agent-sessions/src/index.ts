import {
  type AgentCommand,
  AgentCommandSchema,
  type AgentEventBody,
  type AgentSession,
  checkSpec,
  type Decision,
  type ExitReason,
  type ItemOpenEvent,
  isTerminalToolStatus,
  type Phase,
  type SendCommand,
  type Settings,
  type SettingsEvent,
  type Settled,
  type StartSpec,
  type ToolCall,
  TURN_INPUT_FIELDS,
  type TurnInput,
} from "@keel-kit/agent-contract";
import { type Cancel, createKeyedLane, retry, withTimeout } from "@keel-kit/base";
import type { Sink } from "@keel-kit/event-log";
import { err, invariant, ok } from "@keel-kit/result";
import { createDeltaCoalescer } from "./coalesce.ts";
import type { PermissionPolicy, PolicyContext } from "./policy.ts";
import { declaredTool, refused, requestBook } from "./requests.ts";
import type { ManagerOptions, SessionManager, SessionRecord } from "./types.ts";

export * from "./coalesce.ts";
export * from "./policy.ts";
export type * from "./types.ts";

interface Queued {
  send: SendCommand;
  tab: { tabId?: string };
}
interface Running {
  session?: AgentSession;
  ready: PromiseWithResolvers<ExitReason | undefined>;
  started: boolean;
  spec: StartSpec;
  /** As the engine reports them. With modes made by the host, `mode` is the engine's own. */
  settings: Settings;
  /** The last settings the engine reported, also while their event waits in its lane. */
  latest: Settings;
  pending?: Settings;
  /** The settings that stay in the store once this start succeeds. */
  keep?: Settings;
  /** Set while the start carries settings the person chose, which it can also do without. */
  chosen?: Settings;
  rejected?: boolean;
}
const error = (): Settled => ({ status: "error", message: "Session operation failed" });
function retryable(reason: ExitReason): boolean {
  return reason === "crashed" || reason === "spawn_failed" || reason === "handshake_failed";
}

/** One key. Commands can wait for readiness or an outcome while the event lane keeps moving. */
function createSlot(
  key: string,
  o: ManagerOptions,
  sink: Sink<AgentEventBody>,
  policy: () => PermissionPolicy,
  onIdle: () => void,
) {
  const caps = o.backend.capabilities();
  const commands = createKeyedLane(),
    events = createKeyedLane(),
    saves = createKeyedLane(),
    taps = createKeyedLane();
  const abort = new AbortController();
  const queue: Queued[] = [];
  // A retry can arrive after turn_started has consumed the prompt. Keep accepted
  // ids for the slot lifetime independently of the currently open items.
  const acceptedIds = new Set<string>();
  const items = new Map<string, ItemOpenEvent>();
  const nativeQueued = new Set<string>();
  let phase: Phase = "dormant",
    run: Running | undefined,
    idle: Cancel | undefined;
  let turn: string | undefined,
    busy = false,
    failed = false,
    restarting = false;
  let record: SessionRecord | undefined,
    mode = o.modes?.start ?? "";
  const stopped = () => abort.signal.aborted;
  /** One write at a time, so a slow one never brings back what a later one replaced. */
  function save(change: (was: SessionRecord | undefined) => SessionRecord | undefined) {
    return saves.run(key, async () => {
      const next = change(record);
      if (!next) return;
      await o.store.save(key, next);
      record = next;
    });
  }
  const choose = (settings: Settings) =>
    save((was) => was && { ...was, settings: { ...was.settings, ...settings } });
  /** Reading the history finds a handle that keeps its mark, so a failed write must not end the chat. */
  async function confirmHandle() {
    try {
      await save((was) => {
        if (!was) return undefined;
        const { provisional: _, ...known } = was;
        return known;
      });
    } catch (cause) {
      o.logger?.warn("session.save_failed", { key, err: cause });
    }
  }
  /** Whether the engine never wrote down the saved handle. Any doubt counts as no. */
  async function unknownHandle({ handle, provisional }: SessionRecord, cwd: string) {
    if (!provisional) return false;
    try {
      const history = await o.backend.readHistory?.(handle, { cwd });
      return history?.ok === false && history.error.kind === "not_found";
    } catch {
      return false;
    }
  }
  /** Settings as the app sees them: the host's mode in place of the engine's. */
  const shown = (settings: Settings): Settings => (o.modes ? { ...settings, mode } : settings);
  function settingsEvent(r: Running): SettingsEvent {
    const pending = { ...r.pending };
    if (o.modes) delete pending.mode;
    return {
      type: "settings",
      settings: shown(r.settings),
      ...(Object.keys(pending).length ? { pending } : {}),
    };
  }
  function set(next: Phase) {
    if (phase === next) return;
    phase = next;
    o.onPhase?.(key, next);
  }
  function failure(cause: unknown) {
    if (failed) return;
    failed = true;
    o.logger?.error("session.failed", { key, err: cause });
    abort.abort();
    idle?.();
    requests.clear();
    cancelHook();
    set("failed");
    void run?.session?.stop(0).catch(() => {});
  }
  const coalescer = createDeltaCoalescer({
    clock: o.clock,
    windowMs: o.coalesce?.windowMs ?? 0,
    maxBytes: o.coalesce?.maxBytes ?? Infinity,
    async flush(bodies) {
      try {
        const result = await sink.write(bodies);
        if (result.status !== "landed") throw new Error("Session write did not land");
        for (const tap of o.taps ?? []) {
          void taps
            .run(key, async () => tap(key, bodies))
            .catch((cause: unknown) => o.logger?.error("session.tap_failed", { key, err: cause }));
        }
      } catch (cause) {
        failure(cause);
        throw cause;
      }
    },
  });
  // emit is synchronous. Include deltas still waiting in the event lane when a
  // second sink starts a write in the same tick.
  let lastDelta: Promise<void> | undefined;
  const cancelHook = sink.beforeWrite(async () => {
    await lastDelta;
    await coalescer.drain();
  });
  async function land(b: AgentEventBody) {
    coalescer.push(b);
    if (b.type !== "item_delta") await coalescer.drain();
  }

  async function sendToBackend(c: AgentCommand): Promise<Settled> {
    const session = run?.session;
    if (!session || stopped()) return refused("not_running");
    try {
      const outcome = session.dispatch(c);
      return outcome.status === "pending" ? await outcome.settled : outcome;
    } catch (cause) {
      failure(cause);
      return error();
    }
  }
  const requests = requestBook(key, o, sendToBackend, () => {
    void sendToBackend({ op: "interrupt" });
  });

  function updatePhase() {
    idle?.();
    if (stopped() || !run?.started) return;
    if (requests.waiting) return set("needs_input");
    if (busy || turn !== undefined || nativeQueued.size) return set("working");
    if (queue.length) {
      // An idle observer can stop the session. Keep it working across the handoff.
      set("working");
      void commands.run(key, pump).catch(failure);
      return;
    }
    set("idle");
    idle = o.clock.setTimeout(onIdle, o.idleStopMs);
  }

  function unsupported(input: TurnInput | undefined) {
    return TURN_INPUT_FIELDS.some((f) => input?.[f] !== undefined && !caps.perTurn.includes(f));
  }
  async function deliver({ send, tab }: Queued): Promise<Settled> {
    idle?.();
    const current = run;
    const starting = !busy && turn === undefined;
    if (starting) busy = true;
    let accepted = false;
    try {
      const turnInput = o.turnFor ? await o.turnFor(key, send, tab) : send.turn;
      if (!current || run !== current || stopped()) return refused("not_running");
      if (unsupported(turnInput)) return refused("unsupported");
      const result = await sendToBackend(
        turnInput === undefined ? send : { ...send, turn: turnInput },
      );
      accepted = result.status === "ok";
      if (accepted && caps.midTurnSend === "none") acceptedIds.add(send.clientId);
      if (result.status === "ok" && starting && run === current && busy)
        set(requests.waiting ? "needs_input" : "working");
      return result;
    } finally {
      if (!accepted && starting && run === current && turn === undefined) {
        busy = false;
        updatePhase();
      }
    }
  }
  async function pump() {
    while (queue.length) {
      if (stopped() || !run?.started || busy || turn !== undefined) return;
      const next = queue.shift();
      if (!next) return;
      let result: Settled;
      try {
        result = await deliver(next);
      } catch {
        result = error();
      }
      if (result.status === "ok" || stopped()) return;
      // After a process restart only the backend may know that a prompt with
      // this id already exists. Never invent a second prompt for a rejection.
      if (result.status === "refused" && result.reason === "rejected") continue;
      acceptedIds.add(next.send.clientId);
      const itemId = o.ids.next();
      await land({
        type: "item_open",
        kind: "prompt",
        itemId,
        clientId: next.send.clientId,
        content: next.send.content,
        delivery: "failed",
      });
      await land({ type: "item_final", itemId, delivery: "failed" });
    }
    updatePhase();
  }

  /** The host's modes hold only in the engine mode that asks the host, so an engine that left it goes back. */
  function holdEngineMode(r: Running) {
    const held = caps.hostPolicy?.mode;
    const now = r.pending?.mode ?? r.settings.mode;
    if (!o.modes || !r.started || held === undefined || now === undefined || now === held) return;
    void sendToBackend({ op: "configure", settings: { mode: held } })
      .then(async (result) => {
        if (result.status === "ok" || run !== r || stopped()) return;
        o.logger?.error("session.engine_mode_lost", { key, mode: now });
        await r.session?.stop(0);
      })
      .catch(failure);
  }

  async function configure(settings: Settings): Promise<Settled> {
    const { mode: next, ...rest } = settings;
    const own = o.modes !== undefined && next !== undefined;
    let result: Settled = { status: "ok" };
    if (!own || Object.keys(rest).length)
      result = await sendToBackend({ op: "configure", settings: own ? rest : settings });
    if (result.status !== "ok") return result;
    await choose(settings);
    if (own) {
      mode = next;
      if (run?.started) await land(settingsEvent(run));
    }
    return result;
  }

  async function settleOpen(reason: ExitReason) {
    for (const close of requests.clear()) await land(close);
    for (const [itemId, item] of items) {
      if (item.kind === "tool") await land({ type: "item_final", itemId, status: "cancelled" });
      else if (item.kind === "prompt")
        await land({ type: "item_final", itemId, delivery: "failed" });
      else await land({ type: "item_final", itemId, text: item.text ?? "" });
    }
    items.clear();
    nativeQueued.clear();
    if (turn !== undefined)
      await land({
        type: "turn_ended",
        turnId: turn,
        outcome: reason === "stopped" || reason === "idle" ? "interrupted" : "failed",
      });
    turn = undefined;
    busy = false;
  }

  function policyContext(r: Running, tool: ToolCall | undefined): PolicyContext {
    const declared = declaredTool(r.spec.mcp, tool);
    return {
      key,
      cwd: r.spec.cwd,
      settings: shown(r.latest),
      ...(declared ? { declared } : {}),
    };
  }

  async function receive(r: Running, b: AgentEventBody) {
    if (r !== run || failed) return;
    switch (b.type) {
      case "session_ready": {
        const { handle } = b;
        const { mode: now } = b.settings;
        let keep = r.started ? record?.settings : r.keep;
        // An engine that did not take the saved mode would otherwise be asked for it at every start.
        if (!o.modes && keep?.mode !== undefined && now !== undefined)
          keep = { ...keep, mode: now };
        await save((was) => {
          const known =
            handle === was?.handle
              ? !was.provisional
              : handle === r.spec.resume && r.spec.fork !== true;
          return {
            handle,
            ...(keep ? { settings: keep } : {}),
            ...(known ? {} : { provisional: true }),
          };
        });
        r.settings = b.settings;
        await land(
          o.modes
            ? {
                ...b,
                settings: shown(b.settings),
                offers: { ...b.offers, modes: o.modes.ids },
              }
            : b,
        );
        r.started = true;
        r.ready.resolve(undefined);
        holdEngineMode(r);
        updatePhase();
        return;
      }
      case "session_exited": {
        idle?.();
        if (r.chosen && !r.started && b.reason === "spec_rejected") {
          run = undefined;
          r.rejected = true;
          r.ready.resolve(b.reason);
          return;
        }
        await settleOpen(b.reason);
        await land(b);
        run = undefined;
        r.ready.resolve(b.reason);
        if (!stopped() && r.started && retryable(b.reason)) {
          void restart().catch(failure);
        } else
          set(stopped() || b.reason === "idle" || b.reason === "stopped" ? "dormant" : "failed");
        return;
      }
      case "settings": {
        const was = r.settings.mode ?? record?.settings?.mode;
        const { mode: now } = b.settings;
        if (!o.modes && now !== undefined && was !== undefined && now !== was)
          await choose({ mode: now });
        r.settings = b.settings;
        if (b.pending) r.pending = b.pending;
        else delete r.pending;
        if (o.modes) b = settingsEvent(r);
        break;
      }
      case "turn_started":
        turn = b.turnId;
        busy = true;
        for (const id of b.clientIds) nativeQueued.delete(id);
        for (const [id, item] of items)
          if (item.clientId && b.clientIds.includes(item.clientId)) items.delete(id);
        break;
      case "turn_ended":
        turn = undefined;
        busy = false;
        break;
      case "item_open":
        if (b.kind === "prompt" && b.delivery === "queued" && b.clientId)
          nativeQueued.add(b.clientId);
        if (
          b.kind !== "boundary" &&
          (b.kind !== "prompt" ||
            b.delivery === "queued" ||
            b.delivery === undefined ||
            b.delivery === "delivered")
        )
          items.set(b.itemId, { ...b });
        break;
      case "tool_update":
        if (isTerminalToolStatus(b.status)) items.delete(b.itemId);
        break;
      case "item_delta": {
        const item = items.get(b.itemId);
        if (item && b.channel === "text") item.text = (item.text ?? "") + b.text;
        break;
      }
      case "item_final": {
        const prompt = items.get(b.itemId);
        if (prompt?.clientId) nativeQueued.delete(prompt.clientId);
        items.delete(b.itemId);
        break;
      }
      case "request_open": {
        const { tool } = b.request;
        // A policy may itself write through another sink on this scope.
        lastDelta = undefined;
        await coalescer.drain();
        // A tool allowed for the whole session would no longer reach the host, whatever the next mode says.
        if (o.modes)
          b = {
            ...b,
            request: {
              ...b.request,
              offered: b.request.offered.filter((d) => d !== "allow_session"),
            },
          };
        if (await requests.open(b.request, () => [policy(), policyContext(r, tool)]))
          b = { ...b, by: "policy" };
        break;
      }
      case "request_closed":
        b = requests.close(b);
        break;
    }
    await land(b);
    if (b.type === "settings") holdEngineMode(r);
    if (
      b.type === "turn_started" ||
      b.type === "turn_ended" ||
      b.type === "request_open" ||
      b.type === "request_closed"
    )
      updatePhase();
    if (b.type === "turn_ended" && b.outcome === "completed" && record?.provisional)
      await confirmHandle();
  }

  /** `saved: false` starts without the engine settings the person chose, after the engine refused them. */
  async function start(saved = true): Promise<ExitReason | undefined> {
    if (stopped()) return "stopped";
    set("starting");
    const spec: StartSpec = { ...(await o.specFor(key)) };
    if (stopped()) return "stopped";
    await saves.run(key, async () => {
      record = await o.store.load(key);
    });
    const known = record && !(await unknownHandle(record, spec.cwd));
    if (stopped()) return "stopped";
    if (record && known) {
      delete spec.handle;
      delete spec.fork;
      spec.resume = record.handle;
    } else if (caps.mintHandle && (!spec.resume || spec.fork)) spec.handle ??= o.ids.next();
    const problems = [...checkSpec(spec, caps)];
    const { mode: chosenMode, ...chosen }: Settings = record?.settings ?? {};
    const settings: Settings = { ...spec.settings };
    if (o.modes) {
      const { ids, start: first } = o.modes;
      const wanted = settings.mode;
      if (wanted !== undefined && !ids.includes(wanted))
        problems.push(`settings.mode: ${wanted} is not one of the modes ${ids.join(", ")}`);
      // An app may stop offering a mode that a chat still has saved.
      mode = chosenMode !== undefined && ids.includes(chosenMode) ? chosenMode : (wanted ?? first);
      delete settings.mode;
      spec.hostPolicy = true;
      if (caps.hostPolicy?.mode !== undefined) settings.mode = caps.hostPolicy.mode;
    } else if (chosenMode !== undefined) Object.assign(chosen, { mode: chosenMode });
    if (saved) Object.assign(settings, chosen);
    spec.settings = settings;
    if (problems.length) {
      await land({
        type: "session_exited",
        reason: "spec_rejected",
        resumable: false,
        message: problems.join(", "),
      });
      set("failed");
      return "spec_rejected";
    }
    const { handle } = spec;
    if (handle) await save((was) => ({ ...was, handle, provisional: true }));
    if (stopped()) return "stopped";
    const r: Running = {
      ready: Promise.withResolvers(),
      started: false,
      spec,
      settings,
      latest: settings,
      ...(saved && Object.keys(chosen).length ? { chosen } : {}),
    };
    const keep = saved
      ? record?.settings
      : o.modes && chosenMode
        ? { mode: chosenMode }
        : undefined;
    if (keep) r.keep = keep;
    run = r;
    const emit = (b: AgentEventBody) => {
      if (b.type === "session_ready" || b.type === "settings") r.latest = b.settings;
      const processing = events.run(key, () => receive(r, b)).catch(failure);
      if (b.type === "item_delta") lastDelta = processing;
    };
    try {
      r.session = o.backend.start(spec, {
        clock: o.clock,
        ids: o.ids,
        emit,
        ...(o.logger ? { logger: o.logger } : {}),
      });
    } catch {
      emit({ type: "session_exited", reason: "spawn_failed", resumable: false });
    }
    const result = await withTimeout(r.ready.promise, o.readyTimeoutMs, {
      clock: o.clock,
      signal: abort.signal,
    });
    if (result.ok && r.rejected) {
      o.logger?.warn("session.settings_rejected", { key, settings: r.chosen });
      return start(false);
    }
    if (result.ok) return result.value;
    if (stopped()) return "stopped";
    await r.session?.stop(0);
    await events.idle(key);
    if (run === r)
      await receive(r, { type: "session_exited", reason: "handshake_failed", resumable: false });
    set("failed");
    return "handshake_failed";
  }

  async function restart() {
    restarting = true;
    try {
      const result = await retry(
        async () => {
          const reason = await start();
          if (reason === undefined) return ok();
          if (retryable(reason)) set("backing_off");
          return err({ kind: reason, message: "Restart failed" });
        },
        {
          clock: o.clock,
          random: o.random,
          signal: abort.signal,
          policy: o.restart,
          shouldRetry: (f) => retryable(f.kind),
        },
      );
      if (!result.ok && !stopped()) set("failed");
    } finally {
      restarting = false;
    }
  }

  return {
    get phase() {
      return phase;
    },
    reply: (id: string, d: Decision) => requests.reply(id, d, true),
    async command(c: AgentCommand, tab: { tabId?: string }): Promise<Settled> {
      if (c.op === "respond") return requests.reply(c.requestKey, c.decision, false);
      if (c.op === "withdraw" && caps.midTurnSend === "none") {
        const at = queue.findIndex((q) => q.send.clientId === c.clientId);
        if (at < 0) return refused("rejected");
        queue.splice(at, 1);
        return { status: "ok", delivery: "withdrawn" };
      }
      if (c.op === "interrupt") return sendToBackend(c);
      if (c.op === "configure" && o.modes) {
        const { mode: wanted } = c.settings;
        if (wanted !== undefined && !o.modes.ids.includes(wanted))
          return {
            status: "refused",
            reason: "rejected",
            message: `${wanted} is not one of the modes ${o.modes.ids.join(", ")}`,
          };
      }
      return commands.run(key, async (): Promise<Settled> => {
        if (stopped()) return refused("not_running");
        if (restarting) return refused("not_ready");
        if (!run) {
          let reason: ExitReason | undefined;
          try {
            reason = await start();
          } catch (cause) {
            failure(cause);
            return error();
          }
          if (reason !== undefined)
            return refused(
              reason === "spec_rejected"
                ? "unsupported"
                : reason === "handshake_failed"
                  ? "timeout"
                  : "not_ready",
            );
        }
        if (c.op !== "send") {
          const result = await (c.op === "configure" ? configure(c.settings) : sendToBackend(c));
          updatePhase();
          return result;
        }
        if (acceptedIds.has(c.clientId)) return refused("rejected");
        if (!o.turnFor && unsupported(c.turn)) return refused("unsupported");
        if (caps.midTurnSend === "none" && (busy || turn !== undefined || queue.length)) {
          if (queue.some((q) => q.send.clientId === c.clientId)) return refused("rejected");
          if (queue.length >= o.maxQueued) return refused("busy");
          queue.push({ send: c, tab });
          return { status: "ok", delivery: "queued" };
        }
        return deliver({ send: c, tab });
      });
    },
    async stop(graceMs?: number) {
      abort.abort();
      idle?.();
      queue.length = 0;
      try {
        await run?.session?.stop(graceMs);
        await events.idle(key);
        await coalescer.drain();
        await taps.idle(key);
        await saves.idle(key);
      } finally {
        requests.clear();
        cancelHook();
        if (!failed) set("dormant");
      }
    },
  };
}

export function createSessionManager(o: ManagerOptions): SessionManager {
  invariant(typeof o.policy === "function", "A permission policy is required");
  if (o.modes) {
    invariant(
      o.backend.capabilities().hostPolicy,
      `The backend ${o.backend.id} runs some tools without asking the host, so modes made by the host cannot hold on it. Leave out \`modes\` to offer the engine's own modes, or use a backend that announces hostPolicy`,
    );
    invariant(o.modes.ids.includes(o.modes.start), "modes.start must be one of modes.ids");
  }
  const overrides = new Map<string, PermissionPolicy>(),
    slots = new Map<string, ReturnType<typeof createSlot>>(),
    sinks = new Map<string, Sink<AgentEventBody>>();
  const stopping = new Map<string, Promise<void>>();
  let shuttingDown = false;
  function stop(key: string, graceMs?: number): Promise<void> {
    const pending = stopping.get(key);
    if (pending) return pending;
    const slot = slots.get(key);
    if (!slot) return Promise.resolve();
    const done = slot
      .stop(graceMs)
      .catch((cause: unknown) => o.logger?.error("session.stop_failed", { key, err: cause }))
      .finally(() => {
        slots.delete(key);
        stopping.delete(key);
      });
    stopping.set(key, done);
    return done;
  }
  return {
    get shuttingDown() {
      return shuttingDown;
    },
    phase: (key) => slots.get(key)?.phase ?? "dormant",
    setPolicyOverride(key, p) {
      if (p) overrides.set(key, p);
      else overrides.delete(key);
    },
    stop,
    async shutdown(graceMs) {
      shuttingDown = true;
      await withTimeout(
        Promise.all(Array.from(slots.keys(), (key) => stop(key, graceMs))),
        graceMs,
        { clock: o.clock },
      );
    },
    async dispatch(key, c, tab = {}) {
      try {
        if (shuttingDown || stopping.has(key)) return refused("not_running");
        const parsed = AgentCommandSchema.safeParse(c);
        if (!parsed.success) return refused("rejected");
        let slot = slots.get(key);
        if (!slot) {
          if (c.op === "respond") return refused("unknown_request");
          if (c.op === "interrupt" || c.op === "withdraw") return refused("not_running");
          const sink = sinks.get(key) ?? o.sinkFor(key);
          sinks.set(key, sink);
          slot = createSlot(
            key,
            o,
            sink,
            () => overrides.get(key) ?? o.policy,
            () => {
              void stop(key);
            },
          );
          slots.set(key, slot);
        }
        return await slot.command(parsed.data, tab);
      } catch (cause) {
        o.logger?.error("session.dispatch_failed", { key, err: cause });
        return error();
      }
    },
    async ownerRespond(key, id, d) {
      try {
        const slot = slots.get(key);
        return slot && !shuttingDown && !stopping.has(key)
          ? await slot.reply(id, d)
          : refused("unknown_request");
      } catch {
        return error();
      }
    },
  };
}
