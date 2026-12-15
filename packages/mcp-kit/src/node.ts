import { spawn } from "node:child_process";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import type { InprocTool } from "@keel-kit/agent-contract";
import { type ChildLike, readJsonLines, type Spawner, stopChild } from "@keel-kit/agent-stdio";
import { type Cancel, type Clock, type Random, randomToken } from "@keel-kit/base";
import { invariant } from "@keel-kit/result";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import type { Transport } from "@modelcontextprotocol/sdk/shared/transport.js";
import { JSONRPCMessageSchema } from "@modelcontextprotocol/sdk/types.js";
import type { StdioConnector } from "./index.ts";
import { prepare, type ServerOptions } from "./server.ts";

export function stdioConnector(o: {
  spawner: Spawner;
  env: Readonly<Record<string, string>>;
}): StdioConnector {
  return (spec, clock) => {
    let child: ChildLike | undefined;
    let closed = false;
    const exited = Promise.withResolvers<void>();
    // Estimated grace for each stage, EOF cleanup first and group TERM second.
    const graceMs = 500;
    function malformed(): void {
      transport.onerror?.(new Error("invalid MCP line"));
      void transport.close();
    }
    const transport: Transport = {
      async start() {
        child = await o.spawner.spawn({
          command: spec.command,
          args: spec.args,
          cwd: process.cwd(),
          env: { ...o.env, ...spec.env },
        });

        readJsonLines(
          child.stdout,
          (value) => {
            const msg = JSONRPCMessageSchema.safeParse(value);
            if (msg.success) transport.onmessage?.(msg.data);
            else malformed();
          },
          malformed,
        );
        child.stderr.onData(() => {});
        child.onGone((e) => {
          transport.onerror?.(e);
          void transport.close();
        });
        child.onExit(() => {
          exited.resolve();
          void transport.close();
        });
      },
      send(message) {
        if (!child || closed) return Promise.reject(new Error("MCP pipe closed"));
        // A false write means the stream accepted the line with backpressure.
        child.stdin.write(JSON.stringify(message) + "\n");
        return Promise.resolve();
      },
      async close() {
        if (closed) return;
        closed = true;
        transport.onclose?.();
        if (child) {
          child.stdin.end();
          await new Promise<void>((resolve) => {
            const cancel = clock.setTimeout(resolve, graceMs);
            void exited.promise.then(() => {
              cancel();
              resolve();
            });
          });
          // Reap descendants even if the leader exited cleanly.
          await stopChild(child, { graceMs, clock });
        }
      },
    };
    return transport;
  };
}

export function serveInprocToolsStdio(
  tools: readonly InprocTool[],
  o: ServerOptions,
): { close(): Promise<void> } {
  const server = prepare(tools, o)();
  const ready = server.connect(new StdioServerTransport());
  void ready.catch(() => o.logger?.warn("mcp.start_failed"));
  return {
    async close() {
      await ready;
      await server.close();
    },
  };
}

interface Loopback {
  url: string;
  bearer: string;
  close(): Promise<void>;
}
export async function listenLoopback(
  handler: (req: Request) => Promise<Response>,
  o: { random: Random },
): Promise<Loopback> {
  const bearer = randomToken(o.random);
  const host = "127.0.0.1";
  let authority = "";
  async function serve(req: IncomingMessage, res: ServerResponse): Promise<void> {
    if (
      req.headers.host !== authority ||
      req.headers.authorization !== "Bearer " + bearer ||
      (req.headers.origin !== undefined && req.headers.origin !== "http://" + authority)
    ) {
      res.writeHead(401).end();
      return;
    }
    const controller = new AbortController();
    res.once("close", () => controller.abort());
    const headers = new Headers();
    for (const [key, value] of Object.entries(req.headers))
      if (value !== undefined) headers.set(key, Array.isArray(value) ? value.join(", ") : value);
    const init: RequestInit & { duplex: "half" } = {
      method: req.method ?? "GET",
      headers,
      signal: controller.signal,
      duplex: "half",
    };
    if (init.method !== "GET" && init.method !== "HEAD") init.body = Readable.toWeb(req);
    const response = await handler(new Request("http://" + authority + (req.url ?? "/"), init));
    res.writeHead(response.status, Object.fromEntries(response.headers));
    if (response.body) await pipeline(response.body, res);
    else res.end();
  }
  const server = createServer((req, res) => {
    void serve(req, res).catch(() => {
      if (!res.headersSent) res.writeHead(500);
      res.end();
    });
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, host, resolve);
  });
  const address = server.address();
  invariant(address && typeof address !== "string", "loopback listener requires a port");
  authority = host + ":" + address.port;
  return {
    url: "http://" + authority + "/",
    bearer,
    close: () =>
      new Promise<void>((resolve) => {
        server.close(() => resolve());
        server.closeAllConnections();
      }),
  };
}

interface EofOptions {
  graceMs: number;
  watchdog: boolean;
  onClose?(): Promise<void>;
  clock: Clock;
  stdin?: Pick<Readable, "once" | "off" | "resume" | "readableEnded">;
  exit?: (code: number) => void;
}
// If the event loop stalls during cleanup, the detached child can still enforce the deadline.
// Check parentage again at the deadline so a recycled pid is never targeted.
function watchdog(ms: number): Cancel {
  const child = spawn(
    process.execPath,
    [
      "-e",
      `
 const pid=Number(process.argv[1])
 setTimeout(()=>{if(process.ppid===pid)process.kill(pid,"SIGKILL")},Number(process.argv[2]))`,
      String(process.pid),
      String(ms),
    ],
    { env: {}, stdio: "ignore", detached: true },
  );
  child.on("error", () => {});
  child.unref();
  return () => {
    child.kill();
  };
}
export function exitOnStdinEnd(o: EofOptions): Cancel {
  invariant(
    Number.isFinite(o.graceMs) && o.graceMs >= 0 && o.graceMs <= 2147483647,
    "invalid EOF grace period",
  );
  const stdin = o.stdin ?? process.stdin;
  let active = true;
  let stop: Cancel | undefined;
  function end(): void {
    if (!active) return;
    const disarm = o.watchdog ? watchdog(o.graceMs) : () => {};
    function finish(code: number): void {
      if (!active) return;
      active = false;
      stop?.();
      if (o.exit) o.exit(code);
      else process.exit(code);
    }
    const cancel = o.clock.setTimeout(() => finish(1), o.graceMs);
    stop = () => {
      cancel();
      disarm();
    };
    void Promise.resolve()
      .then(() => o.onClose?.())
      .then(
        () => finish(0),
        () => finish(1),
      );
  }
  if (stdin.readableEnded) end();
  else {
    stdin.once("end", end);
    stdin.resume();
  }
  return () => {
    active = false;
    stdin.off("end", end);
    stop?.();
  };
}
