import { mkdirSync } from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pipeline } from "node:stream/promises";
import { systemClock, systemIds } from "@keel-kit/base";
import { DocumentFailures } from "@keel-kit/documents";
import { err, ok } from "@keel-kit/result";
import { openDatabase } from "@keel-kit/sqlite-kit";
import { author } from "./fixture.ts";
import { type ExampleRequest, endpoint, RequestSchema } from "./protocol.ts";
import { connectSessions } from "./server-sessions.ts";
import { createRepository, invalid } from "./server-store.ts";

function databasePath() {
  const name = process.env.KEEL_WORKSPACE_ID ?? "example";
  if (!/^[a-zA-Z0-9_-]{1,60}$/.test(name)) throw new Error("Invalid example ID");
  const directory = join(tmpdir(), "keel-workspace-" + name);
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  return join(directory, "workspace.db");
}

export async function openHost() {
  const db = openDatabase({
    path: databasePath(),
    busyTimeoutMs: 2000,
    synchronous: "FULL",
    foreignKeys: true,
  });
  if (!db.ok) throw new Error(db.error.message);
  const repository = createRepository(db.value, author);
  const sessions = await connectSessions(repository);
  let interruptSave = false;
  let failPanel = false;
  const streams = new Set<AbortController>();
  const looks = new Map<string, () => void>();
  /** The assistant looks at its sentences again once the typing rests. A look is a write of its own, so one between
   * two keystrokes would make the page send the second one again. */
  function lookLater(documentId: string) {
    looks.get(documentId)?.();
    const look = () => void repository.check(documentId);
    looks.set(documentId, systemClock.setTimeout(look, 700));
  }
  async function handle(request: ExampleRequest) {
    switch (request.op) {
      case "list":
        return ok(repository.library());
      case "rename":
        return repository.rename(request);
      case "create":
        return repository.create(request.title);
      case "status":
        return ok({ ...repository.status(), threads: await sessions.threads() });
      case "setting": {
        const settings = { ...repository.settings(), [request.name]: request.value };
        repository.put("grant", "author", settings);
        if (settings.hideSource) for (const stream of streams) stream.abort();
        return ok(settings);
      }
      case "interruptSave":
        interruptSave = true;
        return ok();
      case "failPanel":
        failPanel = true;
        return ok();
      case "stale":
        lookLater(request.documentId);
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
          lookLater(request.checkpoint.documentId);
          const { generation, head, title } = result.value;
          return ok({ generation, head, title });
        }
        const result = await repository.documents.apply(request.operation);
        if (result.ok) {
          lookLater(request.operation.documentId);
          await sessions.publish();
        }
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
      for (const stop of looks.values()) stop();
      await sessions.close();
      db.value.close();
    },
  };
}
