import type {
  AgentBackend,
  AgentCommand,
  AgentEventBody,
  Decision,
  Phase,
  RequestKind,
  SendCommand,
  Settings,
  Settled,
  StartSpec,
  TurnInput,
} from "@keel-kit/agent-contract";
import type { BackoffPolicy, Clock, IdSource, Random } from "@keel-kit/base";
import type { Sink } from "@keel-kit/event-log";
import type { Logger } from "@keel-kit/log";
import type { PermissionPolicy, SessionModes } from "./policy.ts";
export interface SessionRecord {
  handle: string;
  /** What the person chose in this chat. It wins over the settings of `specFor` at every later start. */
  settings?: Settings;
  /**
   * No turn has completed under this handle yet, so the engine may not know it. A start then asks the
   * backend's readHistory, which must look in the same home as the session.
   */
  provisional?: true;
}
export interface SessionStore {
  load(key: string): Promise<SessionRecord | undefined>;
  /** Replaces the whole record of the key: a field the record leaves out is forgotten. */
  save(key: string, record: SessionRecord): Promise<void>;
}
export interface ManagerOptions {
  backend: AgentBackend;
  policy: PermissionPolicy;
  /**
   * Modes made by the host, which `policy` enforces. They replace the engine's own modes and need a backend
   * with Capabilities.hostPolicy. Without this field a session offers the modes of its engine.
   */
  modes?: SessionModes;
  store: SessionStore;
  sinkFor(key: string): Sink<AgentEventBody>;
  clock: Clock;
  random: Random;
  ids: IdSource;
  logger?: Logger;
  specFor(key: string): StartSpec | Promise<StartSpec>;
  turnFor?(key: string, send: SendCommand, o: { tabId?: string }): TurnInput | Promise<TurnInput>;
  requestTimeoutMs: Partial<Record<RequestKind, number | null>>;
  /** How long a policy may think before the request is denied as unchecked. 30 seconds unless set. */
  policyTimeoutMs?: number;
  ownsRequest?(key: string, requestKey: string): boolean;
  taps?: readonly ((key: string, bodies: readonly AgentEventBody[]) => void | Promise<void>)[];
  idleStopMs: number;
  readyTimeoutMs: number;
  restart: BackoffPolicy;
  maxQueued: number;
  coalesce?: { windowMs: number; maxBytes: number };
  onPhase?(key: string, phase: Phase): void;
}
export interface SessionManager {
  dispatch(key: string, c: AgentCommand, o?: { tabId?: string }): Promise<Settled>;
  ownerRespond(key: string, requestKey: string, d: Decision): Promise<Settled>;
  phase(key: string): Phase;
  setPolicyOverride(key: string, p?: PermissionPolicy): void;
  stop(key: string, graceMs?: number): Promise<void>;
  shutdown(graceMs: number): Promise<void>;
  readonly shuttingDown?: boolean;
}
