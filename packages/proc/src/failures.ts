// The one failure set of proc. Every expected outcome of a spawn, a bounded run, a service start or a lease
// that is not a success is one of these; proc throws only for bugs.
import { defineFailures, type FailureOf, type Failures } from "@keel-kit/result";
import { z } from "zod";

/**
 * Why a launch configuration cannot start: no launch.json, a file that is not JSON or not a launch file,
 * no entry of that name, several entries and no name, only the shell `command` form (never run), or an
 * entry with no start command (a port-only entry).
 */
export const LAUNCH_CONFIG_PROBLEMS = [
  "missing",
  "malformed",
  "no_match",
  "ambiguous",
  "shell_command",
  "no_command",
] as const;
export type LaunchConfigProblem = (typeof LAUNCH_CONFIG_PROBLEMS)[number];

export const ProcFailures: Failures<{
  /** The command could not start. `cmd` is the program only, never its arguments. */
  spawn_failed: { cmd: string };
  port_in_use: { port: number };
  /** The service did not answer in time; `tail` holds its last output lines. */
  server_not_up: { tail: string[] };
  /** The service exited before or while it was used; `tail` holds its last output lines. */
  server_exited: { tail: string[] };
  /** Another holder has the lease; `until` is epoch milliseconds. */
  lease_held: { holder: string; until: number };
  no_lease: {};
  /** A state file (a session record, a lease) exists but cannot be read or trusted; it is left as it is. */
  state_unreadable: {};
  aborted: {};
  /** Supervisor.start found a live supervisor under this session name. */
  session_exists: { session: string };
  /** `.claude/launch.json` gives no startable entry; `reason` says why (LAUNCH_CONFIG_PROBLEMS). */
  bad_launch_config: { reason: LaunchConfigProblem };
}> = defineFailures({
  spawn_failed: z.object({ cmd: z.string() }),
  port_in_use: z.object({ port: z.number() }),
  server_not_up: z.object({ tail: z.array(z.string()) }),
  server_exited: z.object({ tail: z.array(z.string()) }),
  lease_held: z.object({ holder: z.string(), until: z.number() }),
  no_lease: z.object({}),
  state_unreadable: z.object({}),
  aborted: z.object({}),
  session_exists: z.object({ session: z.string() }),
  bad_launch_config: z.object({ reason: z.enum(LAUNCH_CONFIG_PROBLEMS) }),
});
export type ProcFailure = FailureOf<typeof ProcFailures>;
