import { chmod } from "node:fs/promises";
import { createConnection, createServer, type Socket } from "node:net";
import { err, ok } from "@keel-kit/result";
import { z } from "zod";
import { BrowserFailures, failure } from "./failures.ts";
import { type PdfRenderer, pdfRequestSchema } from "./pdf.ts";

export const SIDECAR_PROTOCOL = "keel-pdf/1";
const MAX_FRAME = 64 * 1024 * 1024;
export function encodeFrame(value: unknown): Buffer {
  const body = Buffer.from(JSON.stringify(value));
  if (body.length > MAX_FRAME) throw new RangeError("Frame too large");
  const header = Buffer.alloc(4);
  header.writeUInt32BE(body.length);
  return Buffer.concat([header, body]);
}
export interface FrameReader {
  push(bytes: Uint8Array): unknown[];
  end(): void;
}
export function createFrameReader(): FrameReader {
  const header = Buffer.alloc(4);
  let body: Buffer | undefined;
  let offset = 0;
  return {
    push(bytes) {
      const frames: unknown[] = [];
      let pos = 0;
      while (pos < bytes.length) {
        const target = body ?? header;
        const n = Math.min(bytes.length - pos, target.length - offset);
        target.set(bytes.subarray(pos, pos + n), offset);
        offset += n;
        pos += n;
        if (offset !== target.length) continue;
        offset = 0;
        if (!body) {
          const size = header.readUInt32BE();
          if (!size || size > MAX_FRAME) throw new RangeError("Invalid frame length");
          body = Buffer.alloc(size);
        } else {
          frames.push(JSON.parse(body.toString("utf8")));
          body = undefined;
        }
      }
      return frames;
    },
    end() {
      if (offset || body) throw new Error("Truncated frame");
    },
  };
}
const protocol = z.literal(SIDECAR_PROTOCOL);
const request = z.discriminatedUnion("op", [
  z.object({ protocol, op: z.literal("health") }),
  z.object({ protocol, op: z.literal("pdf"), request: pdfRequestSchema }),
]);
const reply = z.object({
  protocol,
  ok: z.literal(true),
  pdf: z.base64(),
  pages: z.int().positive().optional(),
  blockedRequests: z.int().nonnegative(),
  ms: z.number(),
});
async function respond(renderer: PdfRenderer, input: unknown, signal: AbortSignal) {
  const message = request.parse(input);
  if (message.op === "health") return { protocol: SIDECAR_PROTOCOL, healthy: true };
  const result = await renderer.pdf(message.request, signal);
  if (!result.ok)
    return { protocol: SIDECAR_PROTOCOL, ok: false, error: BrowserFailures.toWire(result.error) };
  const pdf = Buffer.from(result.value.pdf).toString("base64");
  if (pdf.length + 1024 > MAX_FRAME)
    return {
      protocol: SIDECAR_PROTOCOL,
      ok: false,
      error: BrowserFailures.make("too_large", "PDF exceeds frame limit"),
    };
  return { protocol: SIDECAR_PROTOCOL, ok: true, ...result.value, pdf };
}

export interface Sidecar {
  close(): Promise<void>;
}
/** One exchange per connection. The caller owns the renderer and the socket directory. */
export async function serveRenderer(path: string, renderer: PdfRenderer): Promise<Sidecar> {
  const sockets = new Set<Socket>();
  const server = createServer((socket) => {
    sockets.add(socket);
    const abort = new AbortController();
    const reader = createFrameReader();
    socket.on("error", () => socket.destroy());
    socket.on("close", () => {
      abort.abort();
      sockets.delete(socket);
    });
    socket.setTimeout(30000, () => socket.destroy());
    socket.on("data", (chunk) => {
      try {
        const frames = reader.push(typeof chunk === "string" ? Buffer.from(chunk) : chunk);
        if (!frames.length) return;
        reader.end();
        if (frames.length !== 1) {
          socket.destroy();
          return;
        }
        // Keep reading so a client abort closes its print context.
        socket.removeAllListeners("data");
        socket.on("data", () => socket.destroy());
        socket.setTimeout(0);
        void respond(renderer, frames[0], abort.signal)
          .then((result) => socket.end(encodeFrame(result)))
          .catch(() => socket.destroy());
      } catch {
        socket.destroy();
      }
    });
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(path, () => resolve());
  });
  const close = async () => {
    for (const socket of sockets) socket.destroy();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  };
  try {
    await chmod(path, 0o600);
  } catch (e) {
    await close();
    throw e;
  }
  return { close };
}

export interface RendererClient extends PdfRenderer {
  health(): Promise<boolean>;
  exchange(message: unknown, signal?: AbortSignal): Promise<unknown>;
}
export function connectRenderer(path: string): RendererClient {
  const closed = new AbortController();
  function exchange(message: unknown, signal?: AbortSignal): Promise<unknown> {
    return new Promise((resolve, reject) => {
      const frame = encodeFrame(message);
      const reader = createFrameReader();
      const socket = createConnection({
        path,
        signal: signal ? AbortSignal.any([signal, closed.signal]) : closed.signal,
      });
      socket.once("connect", () => socket.write(frame));
      socket.on("error", reject);
      socket.on("close", () => reject(new Error("No sidecar response")));
      socket.on("data", (chunk) => {
        try {
          const frames = reader.push(typeof chunk === "string" ? Buffer.from(chunk) : chunk);
          if (frames.length) {
            reader.end();
            resolve(frames[0]);
            socket.destroy();
          }
        } catch (e) {
          reject(e);
          socket.destroy();
        }
      });
    });
  }
  return {
    exchange,
    async close() {
      closed.abort();
    },
    async health() {
      try {
        return z
          .object({ protocol, healthy: z.literal(true) })
          .safeParse(
            await exchange({ protocol: SIDECAR_PROTOCOL, op: "health" }, AbortSignal.timeout(5000)),
          ).success;
      } catch {
        return false;
      }
    },
    async pdf(r, signal) {
      if (closed.signal.aborted) return failure("closed");
      if (signal?.aborted) return failure("aborted");
      if (!pdfRequestSchema.safeParse(r).success) return failure("render_failed");
      const deadline = AbortSignal.timeout(Math.min(2147483647, Math.ceil(r.timeoutMs)));
      try {
        const raw = await exchange(
          { protocol: SIDECAR_PROTOCOL, op: "pdf", request: r },
          signal ? AbortSignal.any([signal, deadline]) : deadline,
        );
        const failed = z
          .object({ protocol, ok: z.literal(false), error: BrowserFailures.schema })
          .safeParse(raw);
        if (failed.success) return err(failed.data.error);
        const value = reply.parse(raw);
        return ok({
          pdf: Buffer.from(value.pdf, "base64"),
          ms: value.ms,
          blockedRequests: value.blockedRequests,
          ...(value.pages ? { pages: value.pages } : {}),
        });
      } catch {
        return failure(
          closed.signal.aborted
            ? "closed"
            : signal?.aborted
              ? "aborted"
              : deadline.aborted
                ? "pdf_timeout"
                : "render_failed",
        );
      }
    },
  };
}
