import { mkdirSync } from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pipeline } from "node:stream/promises";
import { systemClock, systemIds, withTimeout } from "@keel-kit/base";
import { DocumentFailures } from "@keel-kit/documents";
import { err, ok } from "@keel-kit/result";
import { openDatabase } from "@keel-kit/sqlite-kit";
import { exportFiles } from "./export-server.ts";
import { author } from "./fixture.ts";
import { type ExampleRequest, endpoint, RequestSchema } from "./protocol.ts";
import { connectSessions } from "./server-sessions.ts";
import { createRepository, invalid } from "./server-store.ts";
import { readTrace, traceStatus, updateLinks } from "./trace-server.ts";

function databasePath() {
  const name = process.env.KEEL_WORKSPACE_ID ?? "example";
  if (!/^[a-zA-Z0-9_-]{1,60}$/.test(name)) throw new Error("Invalid example ID");
  const directory = join(tmpdir(), "keel-workspace-" + name);
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  return join(directory, "workspace.db");
}

/** For trying what a crash does: see the README. */
function holdMs() {
  const ms = Number(process.env.KEEL_WORKSPACE_HOLD_MS ?? 0);
  if (!Number.isInteger(ms) || ms < 0) throw new Error("Invalid hold time");
  return ms;
}

export async function openHost(loadPrint: Parameters<typeof exportFiles>[1]) {
  const db = openDatabase({
    path: databasePath(),
    busyTimeoutMs: 2000,
    synchronous: "FULL",
    foreignKeys: true,
  });
  if (!db.ok) throw new Error(db.error.message);
  const repository = createRepository(db.value, author);
  const files = exportFiles(repository, loadPrint);
  // Only the tab that issued the request can vouch for its typing. The wait belongs to this process:
  // after a crash the tool recovers only a send that the transaction already recorded.
  const saves = new Map<
    string,
    { tabId: string; documentId: string; settle: (success: boolean) => void }
  >();
  const sessions = await connectSessions(repository, {
    holdMs: holdMs(),
    async prepareDraft(tabId, documentId, signal) {
      const requestId = systemIds.next();
      const { promise, resolve } = Promise.withResolvers<boolean>();
      saves.set(requestId, { tabId, documentId, settle: resolve });
      try {
        // Estimated deadline for a missing tab: several status polls and a retry of the document write.
        const result = await withTimeout(promise, 15_000, { clock: systemClock, signal });
        return result.ok && result.value;
      } finally {
        saves.delete(requestId);
      }
    },
  });
  let interruptSave = false;
  let failPanel = false;
  const streams = new Set<AbortController>();
  async function handle(request: ExampleRequest) {
    switch (request.op) {
      case "exportPolicy":
      case "file":
        return files.handle(request);
      case "trace":
        return readTrace(repository, sessions.resolve, request.documentId, request.range);
      case "updateLinks": {
        const response = updateLinks(repository, request.action);
        if (response.ok) await sessions.publish();
        return response;
      }
      case "list":
        return ok(repository.library());
      case "rename":
        return repository.rename(request);
      case "create":
        return repository.create(request.title);
      case "standalone":
      case "present":
        return repository.present(request);
      case "status":
        return ok({
          ...repository.status(),
          links: traceStatus(repository),
          threads: await sessions.threads(),
          saves: [...saves].flatMap(([requestId, { tabId, documentId }]) =>
            tabId === request.tabId ? [{ requestId, documentId }] : [],
          ),
        });
      case "stored": {
        const save = saves.get(request.requestId);
        if (save && save.tabId === request.tabId) save.settle(request.success);
        return ok();
      }
      case "setting": {
        const settings = { ...repository.settings(), [request.name]: request.value };
        repository.put("grant", "author", settings);
        if (settings.hideSource) for (const stream of streams) stream.abort();
        return ok(settings);
      }
      case "raise":
        return sessions.raise(request.key);
      case "interruptSave":
        interruptSave = true;
        return ok();
      case "failPanel":
        failPanel = true;
        return ok();
      case "stale":
        return repository.stale(request.documentId);
      case "load": {
        if (failPanel) {
          failPanel = false;
          return err(
            DocumentFailures.make("offline", "The report could not be loaded. Try again."),
          );
        }
        return repository.documents.load(request.documentId);
      }
      case "checkpoint":
      case "apply": {
        if (interruptSave) {
          interruptSave = false;
          return err(
            DocumentFailures.make(
              "offline",
              "Saving was interrupted. Retry to keep these changes.",
            ),
          );
        }
        if (request.op === "checkpoint") {
          const result = repository.apply(request.checkpoint);
          if (!result.ok) return result;
          const { generation, head, title } = result.value;
          return ok({ generation, head, title });
        }
        const result = await repository.documents.apply(request.operation);
        if (result.ok) await sessions.publish();
        return result;
      }
      case "resolve":
        return sessions.resolve(request.query);
      case "resume":
        return repository.resume(request.key);
      case "remember":
        return repository.resume(request.key, request.state);
      default:
        return invalid();
    }
  }

  // A loopback-only demo grants the local author session on page navigation. The API
  // accepts only that session and same-origin, non-simple browser requests.
  const session = "workspace=" + systemIds.next();
  async function serve(req: IncomingMessage, res: ServerResponse, next: () => void) {
    const host = req.headers.host;
    if (
      req.socket.remoteAddress !== "127.0.0.1" ||
      !host ||
      !/^(127\.0\.0\.1|localhost)(:\d+)?$/.test(host)
    ) {
      res.writeHead(403).end();
      return;
    }
    const origin = "http://" + host;
    const url = new URL(req.url ?? "/", origin);
    if (!url.pathname.startsWith(endpoint)) {
      if (req.method === "GET" && req.headers.accept?.includes("text/html")) {
        res.setHeader("Set-Cookie", session + "; Path=" + endpoint + "; HttpOnly; SameSite=Strict");
      }
      next();
      return;
    }
    res.setHeader("Cache-Control", "no-store");
    if (
      req.headers["x-keel-workspace"] !== "1" ||
      !req.headers.cookie?.split(/;\s*/).includes(session) ||
      (req.headers.origin && req.headers.origin !== origin)
    ) {
      res.writeHead(403).end();
      return;
    }
    const stop = new AbortController();
    res.once("close", () => stop.abort());
    const key = url.searchParams.get("key") ?? "";
    let response: Response;
    if (req.method === "GET" && url.pathname === endpoint + "stream") {
      streams.add(stop);
      res.once("close", () => streams.delete(stop));
      const headers = new Headers();
      const cursor = req.headers["last-event-id"];
      if (typeof cursor === "string") headers.set("last-event-id", cursor);
      response = await sessions.stream(key, new Request(url, { headers, signal: stop.signal }));
    } else if (
      req.method === "POST" &&
      (url.pathname === endpoint + "dispatch" || url.pathname === endpoint + "call")
    ) {
      let size = 0;
      const chunks: Buffer[] = [];
      for await (const chunk of req) {
        size += chunk.length;
        if (size > 4 * 1024 * 1024) {
          res.writeHead(413).end();
          return;
        }
        chunks.push(chunk);
      }
      const request = new Request(url, {
        method: "POST",
        body: Buffer.concat(chunks),
        signal: stop.signal,
      });
      if (url.pathname === endpoint + "dispatch") {
        response = await sessions.dispatch(request);
      } else {
        const parsed = RequestSchema.safeParse(await request.json().catch(() => null));
        response = Response.json(parsed.success ? await handle(parsed.data) : invalid());
      }
    } else {
      res.writeHead(404).end();
      return;
    }
    res.writeHead(response.status, Object.fromEntries(response.headers));
    if (response.body) await pipeline(response.body, res, { signal: stop.signal });
    else res.end();
  }
  return {
    serve,
    async close() {
      await files.close();
      await sessions.close();
      db.value.close();
    },
  };
}
