import {
  type AgentBackend,
  type AgentEventBody,
  type AgentSession,
  checkSpec,
  type Part,
  type StartSpec,
} from "@keel-kit/agent-contract";
import { type Clock, type IdSource, systemIds, withTimeout } from "@keel-kit/base";
import { type CallFailure, CallFailures } from "./types.ts";

export interface TurnRunner {
  run(o: {
    system: string;
    content: Part[];
    model: string;
    signal: AbortSignal;
  }): Promise<{ bodies: AgentEventBody[]; failure?: CallFailure & { costUsd?: number } }>;
}

export interface IsolatedRunnerOptions {
  backend: AgentBackend;
  clock: Clock;
  ids?: IdSource;
  stopGraceMs: number;
  scratch(): Promise<{ cwd: string; env: Record<string, string>; remove(): Promise<void> }>;
}

export function isolatedSpec(
  cwd: string,
  env: Readonly<Record<string, string>>,
  systemPromptAppend: string,
): StartSpec {
  return {
    cwd,
    env: { only: env },
    systemPromptAppend,
    settingSources: [],
    plugins: [],
    tools: { only: { allow: [] } },
    mcp: { strict: {} },
    writeFence: "cwd",
    limits: { maxTurns: 1 },
  };
}

async function turn(
  o: IsolatedRunnerOptions,
  spec: StartSpec,
  { content, signal, model }: Parameters<TurnRunner["run"]>[0],
  bodies: AgentEventBody[],
): Promise<(CallFailure & { costUsd?: number }) | undefined> {
  const { backend, clock, ids = systemIds } = o;
  const caps = backend.capabilities();
  const problems = checkSpec(spec, caps);
  if (problems.length)
    return { ...CallFailures.make("unavailable", problems.join("; ")), costUsd: 0 };
  if (signal.aborted) return CallFailures.make("aborted", "Turn aborted");
  const ready = Promise.withResolvers<boolean>();
  const done = Promise.withResolvers<void>();
  let sent = false;
  let ended = false;
  let session: AgentSession | undefined;
  const interrupt = () => {
    ready.resolve(false);
    if (sent && !ended) session?.dispatch({ op: "interrupt" });
    else done.resolve();
  };
  signal.addEventListener("abort", interrupt, { once: true });
  try {
    session = backend.start(spec, {
      clock,
      ids,
      emit(body) {
        bodies.push(body);
        if (body.type === "session_ready") ready.resolve(true);
        if (body.type === "turn_ended" || body.type === "session_exited") {
          ended = true;
          ready.resolve(false);
          done.resolve();
        }
      },
    });
    if (!(await ready.promise) || ended || signal.aborted) return undefined;
    const announced = bodies.find((b) => b.type === "session_ready")?.settings.model;
    if (announced !== undefined && announced !== model)
      return CallFailures.make("model_mismatch", "Backend selected another model", {
        got: announced,
      });
    sent = true;
    const outcome = session.dispatch({ op: "send", clientId: ids.next(), content });
    // A terminal event supersedes an outstanding acknowledgement. A backend that
    // misses its advertised bound must not own scratch or hold up cancellation.
    const acknowledged =
      outcome.status === "pending"
        ? await withTimeout(Promise.race([outcome.settled, done.promise]), caps.settleBoundMs, {
            clock,
            signal,
          })
        : undefined;
    if (acknowledged && !acknowledged.ok) {
      if (acknowledged.error.kind === "timeout") interrupt();
      await withTimeout(done.promise, o.stopGraceMs, { clock });
      return CallFailures.make(acknowledged.error.kind, "Send did not settle");
    }
    const settled = outcome.status === "pending" ? acknowledged?.value : outcome;
    if (!settled) return undefined;
    if (settled.status !== "ok") {
      if (settled.status === "error") return CallFailures.make("error", settled.message);
      return CallFailures.make(
        settled.reason === "busy" ? "busy" : "refused",
        settled.message ?? settled.reason,
      );
    }
    const waited = await withTimeout(done.promise, Infinity, { clock, signal });
    if (!waited.ok) await withTimeout(done.promise, o.stopGraceMs, { clock });
    return undefined;
  } finally {
    signal.removeEventListener("abort", interrupt);
    await session?.stop(o.stopGraceMs);
  }
}

export function isolatedRunner(o: IsolatedRunnerOptions): TurnRunner {
  return {
    async run(request) {
      const bodies: AgentEventBody[] = [];
      const aborted = () => ({ bodies, failure: CallFailures.make("aborted", "Turn aborted") });
      if (request.signal.aborted) return aborted();
      try {
        const scratch = await o.scratch();
        try {
          const spec = isolatedSpec(scratch.cwd, scratch.env, request.system);
          spec.settings = { model: request.model };
          const failure = await turn(o, spec, request, bodies);
          if (request.signal.aborted) return aborted();
          return failure ? { bodies, failure } : { bodies };
        } finally {
          await scratch.remove();
        }
      } catch (cause) {
        return {
          bodies,
          failure: CallFailures.make("unavailable", "Isolated session failed", {}, cause),
        };
      }
    },
  };
}
