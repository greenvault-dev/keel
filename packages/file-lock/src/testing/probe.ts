// The fake probe: a fixed identity and a set of live pids the test edits. Spread it into LockOptions.
import type { Probe } from "../probe.ts";

export interface FakeProbe extends Probe {
  /** The live pids. Delete one to let its process die; add one to start it. */
  readonly alive: Set<number>;
}

export interface FakeProbeOptions {
  readonly host?: string;
  readonly pid?: number;
  readonly instanceId?: string;
  /** Kept as given, so the caller's set and the probe's stay one. Default: a set holding pid. */
  readonly alive?: Set<number>;
}

/** Defaults: host "fake-host", pid 1000, instanceId "fake-instance", and only pid alive. */
export function fakeProbe(o?: FakeProbeOptions): FakeProbe {
  const pid = o?.pid ?? 1000;
  const alive = o?.alive ?? new Set([pid]);
  return {
    host: o?.host ?? "fake-host",
    pid,
    instanceId: o?.instanceId ?? "fake-instance",
    alive,
    isAlive: (p: number): boolean => alive.has(p),
  };
}
