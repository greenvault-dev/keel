// The npm registry read cli-pin needs: one exact version's document and its tarball. The only runtime
// reader of the registry in keel; a second user widens this module rather than copying it.
import type { Cancel, Clock, FetchLike } from "@keel-kit/base";
import { err, ok, type Result } from "@keel-kit/result";
import { z } from "zod";
import { type PinFailure, PinFailures } from "./failures.ts";
import { isTransportUrl, parseSpec } from "./pin.ts";

/** Where a version's tarball is, and the integrity the registry states for it. */
export interface VersionDist {
  readonly tarball: string;
  readonly integrity?: string;
}

const VersionDocSchema = z.looseObject({
  dist: z.looseObject({
    tarball: z.string(),
    integrity: z.string().exactOptional(),
  }),
});

const failed = (message: string, cause?: unknown): PinFailure =>
  PinFailures.make("install_failed", message, {}, cause);

/** 16 MiB: npm's largest version documents are a few hundred KiB. An estimate, kept generous. */
const MAX_VERSION_DOC_BYTES = 16 * 1024 * 1024;

/**
 * 1 GiB, for a pin that records no tarball size. An estimate: the largest measured install (Codex
 * 0.177.4 on linux-arm64) unpacks to 411 MB, and a gzipped tarball is smaller than what it unpacks to.
 */
export const DEFAULT_MAX_TARBALL_BYTES: number = 1024 * 1024 * 1024;

/** The URL of an exact version's document: `<registry>/<name with '/' as %2f>/<version>`. */
export function versionUrl(registry: string, spec: string): string | undefined {
  const parsed = parseSpec(spec);
  if (parsed === undefined) return undefined;
  const base = registry.endsWith("/") ? registry : `${registry}/`;
  return `${base}${parsed.name.replace("/", "%2f")}/${encodeURIComponent(parsed.version)}`;
}

/** Why a transfer ended early: the caller's signal, or no byte for the stall time. */
class Stalled extends Error {}

/**
 * One operation's network reads: a signal for every request, ended by the caller's signal or by a stall,
 * a timer re-armed by every response and chunk. `end` stops the timer.
 */
export interface Transfer {
  readonly signal: AbortSignal;
  /** Something arrived: re-arm the stall timer. */
  touch(): void;
  end(): void;
  /** Why the transfer ended, for the failure's message. */
  why(): string;
}

export function startTransfer(o: {
  readonly signal?: AbortSignal | undefined;
  readonly stallMs: number;
  readonly clock: Clock;
}): Transfer {
  const controller = new AbortController();
  const onAbort = (): void => controller.abort(o.signal?.reason);
  if (o.signal?.aborted === true) onAbort();
  else o.signal?.addEventListener("abort", onAbort, { once: true });
  let timer: Cancel | undefined;
  const arm = (): void => {
    timer?.();
    timer = o.clock.setTimeout(
      () => controller.abort(new Stalled(`nothing arrived for ${String(o.stallMs)} ms`)),
      o.stallMs,
    );
  };
  arm();
  return {
    signal: controller.signal,
    touch: () => {
      if (!controller.signal.aborted) arm();
    },
    end: () => {
      timer?.();
      o.signal?.removeEventListener("abort", onAbort);
    },
    why: () => {
      const reason: unknown = controller.signal.reason;
      if (reason instanceof Stalled) return `it stalled: ${reason.message}`;
      // The caller's reason, when it gave one: `abort("operator cancelled")` or an Error of its own.
      const given = o.signal?.aborted === true ? o.signal.reason : undefined;
      const text =
        given === undefined || (given instanceof DOMException && given.name === "AbortError")
          ? ""
          : given instanceof Error
            ? given.message
            : String(given);
      return text === "" ? "it was cancelled" : `it was cancelled: ${text}`;
    },
  };
}

/** A body that re-arms the transfer's stall timer with every chunk and errors past `maxBytes`. */
export function watchedBody(
  body: ReadableStream<Uint8Array>,
  transfer: Transfer,
  maxBytes: number,
): ReadableStream<Uint8Array> {
  let bytes = 0;
  return body.pipeThrough(
    new TransformStream<Uint8Array, Uint8Array>({
      transform(chunk, controller) {
        transfer.touch();
        bytes += chunk.byteLength;
        if (bytes > maxBytes) {
          controller.error(new Error(`the body exceeds ${String(maxBytes)} bytes`));
          return;
        }
        controller.enqueue(chunk);
      },
    }),
    { signal: transfer.signal },
  );
}

/** The message of a failed read: the transfer's reason when it ended, else the error's own. */
export const readFailure = (transfer: Transfer, e: unknown): string =>
  transfer.signal.aborted ? transfer.why() : e instanceof Error ? e.message : String(e);

async function get(
  fetch: FetchLike,
  url: string,
  what: string,
  transfer: Transfer,
): Promise<Result<Response, PinFailure>> {
  let response: Response;
  try {
    response = await fetch(url, { redirect: "follow", signal: transfer.signal });
  } catch (e) {
    return err(failed(`${what} could not be fetched from ${url}: ${readFailure(transfer, e)}`, e));
  }
  transfer.touch();
  if (!response.ok) {
    await response.body?.cancel().catch(() => undefined);
    return err(failed(`${what} answered ${String(response.status)} at ${url}`));
  }
  return ok(response);
}

/** Reads the registry's document of the spec's exact version. */
export async function fetchVersion(
  fetch: FetchLike,
  registry: string,
  spec: string,
  transfer: Transfer,
): Promise<Result<VersionDist, PinFailure>> {
  const url = versionUrl(registry, spec);
  if (url === undefined) return err(failed(`${spec} is not an exact npm spec`));
  const response = await get(fetch, url, `the version document of ${spec}`, transfer);
  if (!response.ok) return response;
  const body = response.value.body;
  let json: unknown;
  try {
    // A version document is a few KiB; a registry streaming more is not one.
    json =
      body === null
        ? undefined
        : await new Response(watchedBody(body, transfer, MAX_VERSION_DOC_BYTES)).json();
  } catch (e) {
    return err(
      failed(`the version document of ${spec} is not JSON: ${readFailure(transfer, e)}`, e),
    );
  }
  const parsed = VersionDocSchema.safeParse(json);
  if (!parsed.success) {
    return err(failed(`the version document of ${spec} has no dist.tarball`, parsed.error));
  }
  const { tarball, integrity } = parsed.data.dist;
  if (!isTransportUrl(tarball)) {
    return err(
      failed(
        `the version document of ${spec} names its tarball at ${tarball}, which is neither https nor http on a loopback host`,
      ),
    );
  }
  return ok(integrity === undefined ? { tarball } : { tarball, integrity });
}

/**
 * Opens a tarball's body as a stream that ends in an error past `maxBytes`, when the transfer's signal
 * aborts, or when nothing arrives for the stall time.
 */
export async function openTarball(
  fetch: FetchLike,
  url: string,
  transfer: Transfer,
  maxBytes: number,
): Promise<Result<ReadableStream<Uint8Array>, PinFailure>> {
  const response = await get(fetch, url, "the tarball", transfer);
  if (!response.ok) return response;
  const body = response.value.body;
  return body === null
    ? err(failed(`the tarball at ${url} has no body`))
    : ok(watchedBody(body, transfer, maxBytes));
}
