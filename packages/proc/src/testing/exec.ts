// The fake Exec: answers from fixtures keyed by the command line, records every call, starts nothing. It
// follows the real one's codes: a call whose fixture outlasts its deadline reports EXEC_EXIT.timedOut, and a
// command line without a fixture EXEC_EXIT.cannotStart, as a missing program does.
import {
  EXEC_DEFAULT_TIMEOUT_MS,
  EXEC_EXIT,
  type Exec,
  type ExecOptions,
  type ExecOutput,
} from "../exec.ts";

/** What a command answers. Defaults: code 0, empty output, no time taken. */
export interface ExecFixture {
  code?: number;
  stdout?: string;
  stderr?: string;
  /** How long the command would run; longer than the call's deadline reports a timeout. No real wait. */
  durationMs?: number;
}

/** One recorded call, with the environment the real Exec would have given the child. */
export interface ExecCall {
  readonly cmd: string;
  readonly args: readonly string[];
  readonly env: Readonly<Record<string, string>>;
  readonly timeoutMs: number;
  readonly cwd?: string;
}

/** A fixture, or a function of the call that returns one (to answer from env, cwd or arguments). */
export type ExecFixtureSource = ExecFixture | ((call: ExecCall) => ExecFixture);

/** The fixture key of a command line: the command and its arguments joined by single spaces. */
export const execKey = (cmd: string, args: readonly string[]): string => [cmd, ...args].join(" ");

export type FakeExec = Exec & {
  /** Every call so far, oldest first. */
  readonly calls: readonly ExecCall[];
  /** Adds or replaces the fixture of a key. */
  set(key: string, fixture: ExecFixtureSource): void;
};

export interface FakeExecOptions {
  /** The base environment each call's env is laid over, as boundedExec's deps.env. */
  readonly env?: Record<string, string>;
}

/** A fake Exec over fixtures keyed by execKey. */
export function fakeExec(
  fixtures: Readonly<Record<string, ExecFixtureSource>> = {},
  o?: FakeExecOptions,
): FakeExec {
  const table = new Map<string, ExecFixtureSource>(Object.entries(fixtures));
  const calls: ExecCall[] = [];
  const exec = async (
    cmd: string,
    args: readonly string[],
    opts?: ExecOptions,
  ): Promise<ExecOutput> => {
    const call: ExecCall = {
      cmd,
      args: [...args],
      env: { ...o?.env, ...opts?.env },
      timeoutMs: opts?.timeoutMs ?? EXEC_DEFAULT_TIMEOUT_MS,
      ...(opts?.cwd === undefined ? {} : { cwd: opts.cwd }),
    };
    calls.push(call);
    await Promise.resolve();
    const key = execKey(cmd, args);
    const source = table.get(key);
    if (source === undefined) {
      return { code: EXEC_EXIT.cannotStart, stdout: "", stderr: `no fixture for "${key}"` };
    }
    const f = typeof source === "function" ? source(call) : source;
    if ((f.durationMs ?? 0) > call.timeoutMs) {
      return { code: EXEC_EXIT.timedOut, stdout: "", stderr: "" };
    }
    return { code: f.code ?? 0, stdout: f.stdout ?? "", stderr: f.stderr ?? "" };
  };
  return Object.assign(exec, {
    calls,
    set(key: string, fixture: ExecFixtureSource): void {
      table.set(key, fixture);
    },
  });
}
