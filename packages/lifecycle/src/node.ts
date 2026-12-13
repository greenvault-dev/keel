/// <reference types="node" />
// lifecycle/node (node): the real process surface, and an HTTP server bound to a Lifecycle's phases.
// @hono/node-server is an optional peer, imported only here.

import { IncomingMessage, Server, ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { createAdaptorServer, type HttpBindings } from "@hono/node-server";
import { type Clock, sleep, systemClock } from "@keel-kit/base";
import { type Logger, noopLogger } from "@keel-kit/log";
import { invariant } from "@keel-kit/result";
import type { Lifecycle } from "./lifecycle.ts";
import type { ProcessSurface } from "./vocabulary.ts";

/** The running process: process.once for signals, process.exit for the exit code. */
export function processSurface(): ProcessSurface {
  return {
    once(sig, fn) {
      process.once(sig, fn);
    },
    exit(code) {
      process.exit(code);
    },
  };
}

export interface ServeOptions {
  /** The request handler; a Hono app's `fetch` fits. */
  fetch(request: Request, env: HttpBindings): Response | Promise<Response>;
  /** 0 picks a free port; the resolved value names it. */
  port: number;
  host: string;
  lifecycle: Lifecycle;
  /**
   * How long close-connections lets requests in flight finish before closing every connection. It runs
   * inside the lifecycle's deadline, so it must stay below deadlineMs: a grace at or above it ends the
   * shutdown in deadline_exceeded whenever a request outlives the deadline. Default: DEFAULT_CLOSE_GRACE_MS,
   * or half the lifecycle's deadlineMs when that is shorter.
   */
  closeGraceMs?: number;
  /**
   * The clock of that grace, and nothing else: the idle closes once closing run on the next turn of the
   * platform's event loop. Default: the system clock, unref'd.
   */
  clock?: Clock;
  logger?: Logger;
}

/**
 * An estimate: within the default deadline, long enough for an ordinary request to finish. With a shorter
 * deadline the default grace is half of deadlineMs, leaving the later phases the rest.
 */
export const DEFAULT_CLOSE_GRACE_MS = 5_000;

/**
 * Listens on host and port and resolves once listening; a listen error (EADDRINUSE, EACCES) rejects and
 * registers nothing. Then binds the server to the lifecycle: in stop-accepting it closes the listener and
 * the idle keep-alive connections; in close-connections it waits up to closeGraceMs for the requests in
 * flight, then closes every connection left, streams included, and waits for the server to close. When
 * the lifecycle refuses those hooks because its shutdown has gone past them, the server is closed at once
 * and serve rejects. A server error after listening (an accept failure) is logged as
 * lifecycle.server_error and does not end the process.
 */
export async function serve(o: ServeOptions): Promise<{ port: number }> {
  const logger = o.logger ?? noopLogger;
  const clock = o.clock ?? systemClock({ unref: true });
  const deadlineMs = o.lifecycle.deadlineMs;
  const closeGraceMs = o.closeGraceMs ?? Math.min(DEFAULT_CLOSE_GRACE_MS, deadlineMs / 2);
  invariant(Number.isFinite(closeGraceMs) && closeGraceMs >= 0, "closeGraceMs must be 0 or more");
  if (closeGraceMs >= deadlineMs) {
    // Allowed, since a deploy may rely on the deadline to end the process, but it can never finish cleanly.
    logger.warn("lifecycle.close_grace_exceeds_deadline", { closeGraceMs, deadlineMs });
  }
  const server = createAdaptorServer({
    // The adaptor serves HTTP/1.1 here (no createServer override), so env always holds node:http objects.
    fetch: (request, env) => {
      const { incoming, outgoing } = env;
      invariant(
        incoming instanceof IncomingMessage && outgoing instanceof ServerResponse,
        "serve runs an HTTP/1.1 server",
      );
      return o.fetch(request, { incoming, outgoing });
    },
    hostname: o.host,
  });
  invariant(server instanceof Server, "serve runs an HTTP/1.1 server");
  const port = await new Promise<number>((resolve, reject) => {
    server.once("error", reject);
    server.listen(o.port, o.host, () => {
      server.off("error", reject);
      // A server listening on a TCP port always reports an AddressInfo.
      const address = server.address() as AddressInfo; // oxlint-disable-line typescript/no-unsafe-type-assertion
      resolve(address.port);
    });
  });
  const name = `http-server ${o.host}:${port}`;
  // Without a listener a later server error (an accept failure such as EMFILE) would end the process
  // outside the shutdown and its exit code. The listener is attached before control returns to the loop.
  server.on("error", (e: unknown) =>
    logger.error("lifecycle.server_error", { server: name, err: e }),
  );
  // Responses not yet finished. Once closing, a keep-alive connection must not wait for another request:
  // a response whose headers are still unsent goes out with Connection: close, and every connection a
  // finished response leaves idle is closed on the next turn (Node does not close it by itself).
  const active = new Set<ServerResponse>();
  let closing = false;
  server.on("request", (_req: IncomingMessage, res: ServerResponse) => {
    active.add(res);
    if (closing) res.shouldKeepAlive = false;
    res.on("close", () => {
      active.delete(res);
      if (closing) setImmediate(() => server.closeIdleConnections());
    });
  });
  let closed: Promise<void> | undefined;
  const close = (): Promise<void> => {
    closing = true;
    for (const res of active) if (!res.headersSent) res.shouldKeepAlive = false;
    closed ??= new Promise((resolve) => {
      // close() stops the listener and, since Node 19, closes the idle keep-alive connections.
      server.close(() => resolve());
    });
    return closed;
  };
  o.lifecycle.onShutdown("stop-accepting", name, () => {
    void close();
    logger.info("lifecycle.server_closing", { server: name });
  });
  // Phases run in order, so close-connections is the last chance to close the server: if it is refused
  // (shutdown has reached it while listen was pending), nothing else ever would.
  const bound = o.lifecycle.onShutdown("close-connections", name, async () => {
    const done = close();
    server.closeIdleConnections();
    const grace = new AbortController();
    const first = await Promise.race([
      done.then(() => "closed" as const),
      sleep(closeGraceMs, { clock, signal: grace.signal }).then(() => "grace" as const),
    ]);
    grace.abort();
    if (first === "grace") {
      logger.warn("lifecycle.server_connections_forced", {
        server: name,
        closeGraceMs,
        open: active.size,
      });
      server.closeAllConnections();
    }
    await done;
  });
  if (!bound) {
    const done = close();
    server.closeAllConnections();
    await done;
    logger.warn("lifecycle.server_too_late", { server: name });
    throw new Error(`serve: the lifecycle is past close-connections; ${name} was closed at once`);
  }
  logger.info("lifecycle.server_listening", { host: o.host, port });
  return { port };
}
