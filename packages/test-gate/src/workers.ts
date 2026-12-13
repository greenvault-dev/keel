// Worker sizing from idle cores. Pure: the cpu count and the one-minute load come in.

/** What pickWorkers sizes from. */
export interface WorkerInputs {
  /** Logical cores available to this process. */
  readonly cpus: number;
  /** The one-minute load average. */
  readonly load1: number;
  /** True inside a gated run, which holds the machine lock and may use most of the machine. */
  readonly gated: boolean;
}

/**
 * Idle cores, `cpus - round(load1)`. A gated run takes up to cpus - 1 of them and never drops below half the
 * cores, because a queued gate starts while the one-minute load still counts the gate before it. An ungated
 * run takes at most half the cores and never fewer than 2. Always at least 1.
 */
export function pickWorkers(i: WorkerInputs): number {
  const cpus = Number.isFinite(i.cpus) && i.cpus >= 1 ? Math.floor(i.cpus) : 1;
  const load = Number.isFinite(i.load1) && i.load1 > 0 ? i.load1 : 0;
  const idle = cpus - Math.round(load);
  const half = Math.floor(cpus / 2);
  return i.gated ? Math.max(1, half, Math.min(cpus - 1, idle)) : Math.max(2, Math.min(half, idle));
}
