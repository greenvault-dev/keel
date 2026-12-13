// The process contract's scenarios: what a harness arms and delivers, and what it reports back. Shared by
// the fake harness here and by any harness that drives a real process.

import type { ProcessSurface, ShutdownSignal } from "../vocabulary.ts";
import { type FakeProcess, fakeProcess, type ProcessEnd } from "./process.ts";

/**
 * A harness arms a fresh process with armScenario, delivers the signals of `deliver` in order (stopping
 * once the process has ended), and then, while the process still runs, calls exit(0) on its surface.
 */
export interface ProcessScenario {
  /** A once handler is registered for each, in this order. */
  readonly handle: readonly ShutdownSignal[];
  readonly deliver: readonly ShutdownSignal[];
  /** The handler of this signal calls exit(code) after reporting. */
  readonly exitOn?: { readonly signal: ShutdownSignal; readonly code: number };
}

export interface ProcessOutcome {
  /** The signals whose handlers ran, in order. */
  readonly handled: readonly ShutdownSignal[];
  readonly ended: ProcessEnd;
}

/** Runs one scenario against a process and reports the outcome. */
export type ProcessHarness = (scenario: ProcessScenario) => Promise<ProcessOutcome>;

/** Registers the scenario's handlers on a surface; each reports its signal, then exits when exitOn says. */
export function armScenario(
  surface: ProcessSurface,
  scenario: ProcessScenario,
  report: (sig: ShutdownSignal) => void,
): void {
  for (const sig of scenario.handle) {
    surface.once(sig, () => {
      report(sig);
      if (scenario.exitOn?.signal === sig) surface.exit(scenario.exitOn.code);
    });
  }
}

/** The harness over fakeProcess: signals are delivered in-process. */
export const fakeProcessHarness: ProcessHarness = (scenario) => {
  const p: FakeProcess = fakeProcess();
  const handled: ShutdownSignal[] = [];
  armScenario(p, scenario, (sig) => handled.push(sig));
  for (const sig of scenario.deliver) {
    if (p.ended !== undefined) break;
    p.emit(sig);
  }
  if (p.ended === undefined) p.exit(0);
  const ended = p.ended ?? { kind: "exit", code: 0 };
  return Promise.resolve({ handled, ended });
};
