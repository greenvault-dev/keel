// The host guard: a database test run creates and drops databases and roles, so it never reaches a host
// that is not this machine unless the caller says so. The host is read the way pg itself reads the URL
// (query `host`, socket paths and the PGHOST fallback included), so the guard and the connection agree.
import { isLoopbackHost } from "@keel-kit/http-guard";
import {
  defineFailures,
  err,
  type FailureOf,
  type Failures,
  ok,
  type Result,
} from "@keel-kit/result";
import { Client } from "pg";
import { z } from "zod";

export const HostFailures: Failures<{ remote_host: { host: string } }> = defineFailures({
  remote_host: z.object({ host: z.string() }),
});
export type HostFailure = FailureOf<typeof HostFailures>;

/**
 * Ok when `url` names this machine: a Unix socket path, `localhost`, or a loopback address (127.0.0.0/8,
 * ::1, ::ffff:127.0.0.0/104). Anything else, `*.localhost` and an unreadable URL included, is `remote_host`
 * unless `allowRemote` is set. The host is the one pg would connect to, so `?host=` in the query and an empty host that falls back
 * to PGHOST are judged as pg would use them. The failure names the host, never the URL.
 */
export function assertLocalHost(url: string, allowRemote: boolean): Result<void, HostFailure> {
  if (allowRemote) return ok();
  const host = hostOf(url);
  if (host !== undefined && isLocalHost(host)) return ok();
  const shown = host ?? "<unreadable url>";
  return err(
    HostFailures.make(
      "remote_host",
      `refusing a database test run against ${shown}: only this machine is allowed unless allowRemote is set`,
      { host: shown },
    ),
  );
}

/** The host pg would connect to for `url`, or undefined when pg cannot read the URL. */
function hostOf(url: string): string | undefined {
  try {
    // Building a client parses the connection string and applies the environment fallbacks; it does
    // not connect.
    const host: unknown = new Client({ connectionString: url }).host;
    return typeof host === "string" && host !== "" ? host : undefined;
  } catch {
    return undefined;
  }
}

const SUBDOMAIN_OF_LOCALHOST = /\.localhost\.?$/;

/**
 * Loopback as http-guard's isLoopbackHost reads it (localhost, 127.0.0.0/8, ::1 and ::ffff:127.0.0.0/104 in
 * any spelling, one trailing dot allowed), narrowed for a connection: a name other than `localhost` itself
 * (`*.localhost`) is refused, because pg hands names to the system resolver and only `localhost` is
 * resolved on the machine everywhere; a socket path is this machine.
 */
export function isLocalHost(host: string): boolean {
  if (host.startsWith("/")) return true;
  if (!isLoopbackHost(host)) return false;
  return !SUBDOMAIN_OF_LOCALHOST.test(host.trim().toLowerCase());
}
