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
 * ::1, ::ffff:127.0.0.0/104). Anything else, `*.localhost`, `localhost.` and an unreadable URL included, is `remote_host`
 * unless `allowRemote` is set. The host is the one pg would connect to, so `?host=` in the query and an empty host that falls back
 * to PGHOST are judged as pg would use them. The failure names the host, never the URL; a string that is neither
 * a URL with a scheme nor a socket path is refused as unreadable, with `host` set to `<unreadable url>`.
 */
export function assertLocalHost(url: string, allowRemote: boolean): Result<void, HostFailure> {
  if (allowRemote) return ok();
  const host = hostOf(url);
  if (host !== undefined && isLocalHost(host)) return ok();
  if (host === undefined) {
    return err(
      HostFailures.make(
        "remote_host",
        `refusing a database test run: the connection string is not a URL with a scheme (postgres://host/db, socket:/dir?db=name) or a socket path, so its host cannot be told`,
        { host: UNREADABLE_HOST },
      ),
    );
  }
  return err(
    HostFailures.make(
      "remote_host",
      `refusing a database test run against ${host}: only this machine is allowed unless allowRemote is set`,
      { host },
    ),
  );
}

/** The `host` of the failure for a connection string whose host cannot be told. */
const UNREADABLE_HOST = "<unreadable url>";

/**
 * The host pg would connect to for `url`, or undefined when pg cannot read the URL. pg resolves a string
 * that is neither a socket path nor an absolute URL against its own placeholder base, so `not a url` or a
 * bare `db.example.com` would come back as the made-up host `base`; such a string counts as unreadable.
 */
function hostOf(url: string): string | undefined {
  if (!url.startsWith("/") && !/^[a-z][a-z0-9+.-]*:/i.test(url)) return undefined;
  try {
    // Building a client parses the connection string and applies the environment fallbacks; it does
    // not connect.
    const host: unknown = new Client({ connectionString: url }).host;
    return typeof host === "string" && host !== "" ? host : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Loopback as http-guard's isLoopbackHost reads it for a connection by name (`subdomains: false`): the bare
 * name `localhost`, 127.0.0.0/8, ::1 and ::ffff:127.0.0.0/104 in any spelling. `*.localhost` and a trailing
 * dot (`localhost.`) are refused there, because pg hands names to the system resolver and a fully qualified
 * `localhost.` can go to DNS like any other name. A socket path is this machine.
 */
export function isLocalHost(host: string): boolean {
  if (host.startsWith("/")) return true;
  return isLoopbackHost(host, { subdomains: false });
}
