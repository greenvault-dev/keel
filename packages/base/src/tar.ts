// Neutral subpath: a streaming reader of tar archives. Entries come one at a time, each body a stream of its own,
// so an archive of any size is read in constant memory. Hostile input ends the read with a typed failure.
import {
  defineFailures,
  err,
  type FailureOf,
  type Failures,
  invariant,
  ok,
  type Result,
} from "@keel-kit/result";
import { z } from "zod";
import { unsafePathReason } from "./names.ts";

export const TAR_ENTRY_TYPES = [
  "file",
  "directory",
  "symlink",
  "hardlink",
  "character-device",
  "block-device",
  "fifo",
] as const;
export type TarEntryType = (typeof TAR_ENTRY_TYPES)[number];

/** Why a path or link was refused. */
export const TAR_UNSAFE_REASONS = [
  "absolute",
  "parent",
  "empty",
  "backslash",
  "nul",
  "through-link",
  "link-escapes",
] as const;
export type TarUnsafeReason = (typeof TAR_UNSAFE_REASONS)[number];

export const TarFailures: Failures<{
  malformed: { offset: number; reason: string };
  /** `path` is the member as written; `target` is set when the member's link target was refused. */
  unsafe_path: { path: string; reason: TarUnsafeReason; target?: string };
  oversized: { offset: number; bytes: number; limit: number };
  unsupported: { path: string; typeflag: string };
  unreadable: {};
}> = defineFailures({
  malformed: z.object({ offset: z.number(), reason: z.string() }),
  unsafe_path: z.object({
    path: z.string(),
    reason: z.enum(TAR_UNSAFE_REASONS),
    target: z.string().exactOptional(),
  }),
  oversized: z.object({ offset: z.number(), bytes: z.number(), limit: z.number() }),
  unsupported: z.object({ path: z.string(), typeflag: z.string() }),
  unreadable: z.object({}),
});
export type TarFailure = FailureOf<typeof TarFailures>;

/** One member of an archive, valid only while the visitor that received it runs. */
export interface TarEntry {
  /** Relative, '/' separated, normalised: no `.` segment, no trailing slash, never `..` or absolute. */
  readonly path: string;
  readonly type: TarEntryType;
  /** Permission bits, setuid, setgid and sticky included (`mode & 0o7777`), as the archive holds them. */
  readonly mode: number;
  /** Body bytes; 0 for everything but a file. */
  readonly size: number;
  /**
   * A symlink's target as written (relative, checked to stay inside the root), or a hardlink's target as a
   * normalised archive path. Undefined for other types.
   */
  readonly linkTarget?: string;
  /** The body, `size` bytes. Read it inside the visitor or not at all; what is left unread is skipped. */
  readonly body: ReadableStream<Uint8Array>;
}

export interface TarReadOptions {
  /** Gunzip the source first, through the platform's DecompressionStream. Default false. */
  readonly gzip?: boolean;
  /** The largest pax or GNU long-name header body accepted, in bytes; larger is `oversized`. Default 65536. */
  readonly maxHeaderBytes?: number;
}

/** What the visitor returns: nothing to go on, `"stop"` to end the read early with success. */
export type TarVisit = void | "stop";

const BLOCK = 512;
const textDecoder = new TextDecoder();

/** Bytes pulled from a ReadableStream on demand, with a running offset. */
class ByteSource {
  readonly #reader: ReadableStreamDefaultReader<Uint8Array>;
  #chunk: Uint8Array = new Uint8Array(0);
  offset = 0;
  /** The source failed: its stream errored. */
  failed = false;

  constructor(stream: ReadableStream<Uint8Array>) {
    this.#reader = stream.getReader();
  }

  /** Fills the current chunk; false at the end of the stream. */
  async #fill(): Promise<boolean> {
    while (this.#chunk.length === 0) {
      let next: Awaited<ReturnType<ReadableStreamDefaultReader<Uint8Array>["read"]>>;
      try {
        next = await this.#reader.read();
      } catch (e) {
        this.failed = true;
        throw e;
      }
      if (next.done) return false;
      this.#chunk = next.value;
    }
    return true;
  }

  /** Up to `max` bytes, at least one; undefined at the end of the stream. The view may be reused by the caller. */
  async take(max: number): Promise<Uint8Array | undefined> {
    if (!(await this.#fill())) return undefined;
    const n = Math.min(max, this.#chunk.length);
    const out = this.#chunk.subarray(0, n);
    this.#chunk = this.#chunk.subarray(n);
    this.offset += n;
    return out;
  }

  /** Exactly n bytes copied into a fresh array, or the count read before the end of the stream. */
  async exact(n: number): Promise<Uint8Array | number> {
    const out = new Uint8Array(n);
    let have = 0;
    while (have < n) {
      const part = await this.take(n - have);
      if (part === undefined) return have;
      out.set(part, have);
      have += part.length;
    }
    return out;
  }

  /** Skips n bytes; false when the stream ended first. */
  async skip(n: number): Promise<boolean> {
    let left = n;
    while (left > 0) {
      const part = await this.take(left);
      if (part === undefined) return false;
      left -= part.length;
    }
    return true;
  }

  async cancel(): Promise<void> {
    try {
      await this.#reader.cancel();
    } catch {
      // The source already errored; nothing is left to release.
    }
  }
}

/** A NUL-terminated field as text. */
function field(header: Uint8Array, from: number, length: number): string {
  const slice = header.subarray(from, from + length);
  const nul = slice.indexOf(0);
  return textDecoder.decode(nul < 0 ? slice : slice.subarray(0, nul));
}

/** A numeric field: octal digits, or GNU base-256 when the top bit of its first byte is set. */
function numeric(header: Uint8Array, from: number, length: number): number | undefined {
  const first = header[from] ?? 0;
  if ((first & 0x80) !== 0) {
    if ((first & 0x40) !== 0) return undefined; // negative
    let n = first & 0x3f;
    for (let i = from + 1; i < from + length; i += 1) {
      n = n * 256 + (header[i] ?? 0);
      if (n > Number.MAX_SAFE_INTEGER) return undefined;
    }
    return n;
  }
  const text = field(header, from, length).trim();
  if (text === "") return 0;
  if (!/^[0-7]+$/.test(text)) return undefined;
  const n = Number.parseInt(text, 8);
  return Number.isSafeInteger(n) ? n : undefined;
}

/** The header checksum holds the sum of its bytes with the checksum field read as spaces, unsigned or signed. */
function checksumOk(header: Uint8Array): boolean {
  const stored = numeric(header, 148, 8);
  if (stored === undefined) return false;
  let unsigned = 0;
  let signed = 0;
  for (let i = 0; i < BLOCK; i += 1) {
    const b = i >= 148 && i < 156 ? 0x20 : (header[i] ?? 0);
    unsigned += b;
    signed += b > 127 ? b - 256 : b;
  }
  return stored === unsigned || stored === signed;
}

/** pax records (`<len> <key>=<value>\n`), or undefined when one is malformed. */
function paxRecords(body: Uint8Array): Map<string, string> | undefined {
  const records = new Map<string, string>();
  let at = 0;
  while (at < body.length) {
    if (body[at] === 0) break; // NUL padding after the last record
    const space = body.indexOf(0x20, at);
    if (space < 0) return undefined;
    const lengthText = textDecoder.decode(body.subarray(at, space));
    if (!/^[1-9][0-9]*$/.test(lengthText)) return undefined;
    const length = Number(lengthText);
    const end = at + length;
    if (end > body.length || body[end - 1] !== 0x0a) return undefined;
    const record = textDecoder.decode(body.subarray(space + 1, end - 1));
    const eq = record.indexOf("=");
    if (eq <= 0) return undefined;
    records.set(record.slice(0, eq), record.slice(eq + 1));
    at = end;
  }
  return records;
}

type PathCheck = { ok: true; segments: string[] } | { ok: false; reason: TarUnsafeReason };

/** Splits an archive path into its normalised segments, refusing anything that could leave the root. */
function checkPath(path: string): PathCheck {
  // The rule of isSafeRelativePath, except that empty and `.` segments are dropped, as tar writes them.
  const reason = unsafePathReason(path);
  if (reason !== undefined) return { ok: false, reason };
  return { ok: true, segments: path.split("/").filter((s) => s !== "" && s !== ".") };
}

/** Whether a proper ancestor of the path, or the path itself when `self`, is a symlink seen earlier. */
function throughLink(
  segments: readonly string[],
  links: ReadonlySet<string>,
  self: boolean,
): boolean {
  const last = self ? segments.length : segments.length - 1;
  for (let i = 1; i <= last; i += 1) if (links.has(segments.slice(0, i).join("/"))) return true;
  return false;
}

/**
 * Resolves a symlink target from the link's own folder, lexically. Refuses an absolute target, one that
 * climbs above the root, and one that passes through an earlier symlink before its last segment.
 */
function checkSymlink(
  dir: readonly string[],
  target: string,
  links: ReadonlySet<string>,
): TarUnsafeReason | undefined {
  if (target.includes("\0")) return "nul";
  if (target.includes("\\")) return "backslash";
  if (target.startsWith("/") || /^[A-Za-z]:/.test(target)) return "absolute";
  const at = [...dir];
  const steps = target.split("/").filter((s) => s !== "" && s !== ".");
  for (const [i, step] of steps.entries()) {
    if (step === "..") {
      if (at.length === 0) return "link-escapes";
      at.pop();
    } else at.push(step);
    if (i < steps.length - 1 && links.has(at.join("/"))) return "through-link";
  }
  return undefined;
}

const TYPEFLAGS: Readonly<Record<string, TarEntryType>> = {
  "0": "file",
  "\0": "file",
  "7": "file",
  "1": "hardlink",
  "2": "symlink",
  "3": "character-device",
  "4": "block-device",
  "5": "directory",
  "6": "fifo",
};

const EMPTY_BODY = (): ReadableStream<Uint8Array> =>
  new ReadableStream<Uint8Array>({
    start(controller) {
      controller.close();
    },
  });

const unreadable = (e: unknown): TarFailure =>
  TarFailures.make("unreadable", "the archive stream failed", {}, e);
const malformed = (offset: number, reason: string): TarFailure =>
  TarFailures.make("malformed", `the archive is malformed at byte ${offset}: ${reason}`, {
    offset,
    reason,
  });
const unsafe = (path: string, reason: TarUnsafeReason): TarFailure =>
  TarFailures.make("unsafe_path", `refused archive path (${reason})`, { path, reason });
/** A link member whose target is refused: the member and the target are both named. */
const unsafeTarget = (path: string, target: string, reason: TarUnsafeReason): TarFailure =>
  TarFailures.make("unsafe_path", `refused link target of an archive member (${reason})`, {
    path,
    reason,
    target,
  });

/** A pax or GNU header body, read whole under the cap. */
async function headerBody(
  bytes: ByteSource,
  at: number,
  size: number,
  maxHeaderBytes: number,
): Promise<Uint8Array | TarFailure> {
  if (size > maxHeaderBytes) {
    return TarFailures.make("oversized", `a header of ${size} bytes is above the limit`, {
      offset: at,
      bytes: size,
      limit: maxHeaderBytes,
    });
  }
  const body = await bytes.exact(size);
  if (typeof body === "number") return malformed(bytes.offset, "cut short in a header");
  if (!(await bytes.skip(pad(size)))) return malformed(bytes.offset, "cut short in padding");
  return body;
}

/**
 * Reads a tar archive from `source` and calls `visit` with each entry in archive order, waiting for it before
 * the next. ustar (with its name prefix), pax extended headers (`path`, `linkpath`, `size`) and GNU long
 * names and link names are read; pax global headers are skipped, and so is a root entry (`./`). A body is a
 * stream of the source itself, so nothing is held beyond one chunk: pipe it to disk inside the visitor; what
 * the visitor leaves unread is skipped. Returns the number of entries visited.
 *
 * Fails, and stops reading, on hostile or broken input: `unsafe_path` for an absolute path, a `..` segment, a
 * backslash or NUL, a path below an earlier symlink, or a link whose target leaves the root; `oversized` for
 * a pax or long-name header above `maxHeaderBytes`; `malformed` for a bad checksum, a bad number, a bad pax
 * record or an archive cut short; `unsupported` for a type other than those in TAR_ENTRY_TYPES (sparse,
 * multi-volume); `unreadable` when the source stream errors, gzip included. An archive that ends at a header
 * boundary without its two zero blocks is read as complete. A throw from `visit` is a bug and reaches the
 * caller, unless the source failed underneath it, which returns that failure instead.
 */
export async function readTar(
  source: ReadableStream<Uint8Array>,
  visit: (entry: TarEntry) => TarVisit | Promise<TarVisit>,
  o?: TarReadOptions,
): Promise<Result<{ entries: number }, TarFailure>> {
  const maxHeaderBytes = o?.maxHeaderBytes ?? 65_536;
  invariant(
    Number.isSafeInteger(maxHeaderBytes) && maxHeaderBytes >= 0,
    "readTar needs a whole maxHeaderBytes >= 0",
  );
  const stream = o?.gzip === true ? gunzip(source) : source;
  const bytes = new ByteSource(stream);
  let bodyFailure: TarFailure | undefined;

  const run = async (): Promise<Result<{ entries: number }, TarFailure>> => {
    const links = new Set<string>();
    let entries = 0;
    let pax = new Map<string, string>();
    let longName: string | undefined;
    let longLink: string | undefined;

    for (;;) {
      const at = bytes.offset;
      const header = await bytes.exact(BLOCK);
      if (typeof header === "number") {
        if (header === 0) break; // ended at a header boundary
        return err(malformed(bytes.offset, "cut short in a header"));
      }
      if (header.every((b) => b === 0)) break;
      if (!checksumOk(header)) return err(malformed(at, "bad header checksum"));
      const headerSize = numeric(header, 124, 12);
      if (headerSize === undefined) return err(malformed(at, "bad size field"));
      const typeflag = String.fromCharCode(header[156] ?? 0);

      if (typeflag === "x" || typeflag === "g") {
        const body = await headerBody(bytes, at, headerSize, maxHeaderBytes);
        if (!(body instanceof Uint8Array)) return err(body);
        const records = paxRecords(body);
        if (records === undefined) return err(malformed(at, "bad pax record"));
        if (typeflag === "x") pax = records;
        continue;
      }
      if (typeflag === "L" || typeflag === "K") {
        const body = await headerBody(bytes, at, headerSize, maxHeaderBytes);
        if (!(body instanceof Uint8Array)) return err(body);
        const nul = body.indexOf(0);
        const text = textDecoder.decode(nul < 0 ? body : body.subarray(0, nul));
        if (typeflag === "L") longName = text;
        else longLink = text;
        continue;
      }

      const magic = field(header, 257, 6);
      const prefix = magic === "ustar" ? field(header, 345, 155) : "";
      const name = field(header, 0, 100);
      const rawPath = pax.get("path") ?? longName ?? (prefix === "" ? name : `${prefix}/${name}`);
      const rawLink = pax.get("linkpath") ?? longLink ?? field(header, 157, 100);
      const paxSize = pax.get("size");
      pax = new Map();
      longName = undefined;
      longLink = undefined;

      let size = headerSize;
      if (paxSize !== undefined) {
        if (!/^[0-9]+$/.test(paxSize) || !Number.isSafeInteger(Number(paxSize)))
          return err(malformed(at, "bad pax size"));
        size = Number(paxSize);
      }
      const mode = numeric(header, 100, 8);
      if (mode === undefined) return err(malformed(at, "bad mode field"));

      const type = TYPEFLAGS[typeflag];
      if (type === undefined) {
        return err(
          TarFailures.make("unsupported", `unsupported entry type ${JSON.stringify(typeflag)}`, {
            path: rawPath,
            typeflag,
          }),
        );
      }
      const checked = checkPath(rawPath);
      if (!checked.ok) return err(unsafe(rawPath, checked.reason));
      const segments = checked.segments;
      const path = segments.join("/");
      if (path === "" && type !== "directory") return err(unsafe(rawPath, "empty"));
      if (throughLink(segments, links, false)) return err(unsafe(rawPath, "through-link"));

      let linkTarget: string | undefined;
      if (type === "symlink") {
        const reason = checkSymlink(segments.slice(0, -1), rawLink, links);
        if (reason !== undefined) return err(unsafeTarget(rawPath, rawLink, reason));
        linkTarget = rawLink;
        links.add(path);
      } else if (type === "hardlink") {
        const target = checkPath(rawLink);
        if (!target.ok) return err(unsafeTarget(rawPath, rawLink, target.reason));
        if (target.segments.length === 0) return err(unsafeTarget(rawPath, rawLink, "empty"));
        if (throughLink(target.segments, links, false))
          return err(unsafeTarget(rawPath, rawLink, "through-link"));
        linkTarget = target.segments.join("/");
      }

      // Only a file carries data blocks; the size of any other type is ignored, as tar does.
      const bodySize = type === "file" ? size : 0;
      if (path === "") {
        if (!(await bytes.skip(bodySize + pad(bodySize))))
          return err(malformed(bytes.offset, "cut short in a body"));
        continue;
      }

      let left = bodySize;
      let open = true;
      const body =
        bodySize === 0
          ? EMPTY_BODY()
          : new ReadableStream<Uint8Array>(
              {
                async pull(controller) {
                  if (!open) {
                    controller.error(new Error("a tar entry body is read only inside its visitor"));
                    return;
                  }
                  let part: Uint8Array | undefined;
                  try {
                    part = await bytes.take(Math.min(left, 65_536));
                  } catch (e) {
                    bodyFailure = unreadable(e);
                    controller.error(e);
                    return;
                  }
                  if (part === undefined) {
                    bodyFailure = malformed(bytes.offset, "cut short in a body");
                    controller.error(new Error("the tar archive ends inside an entry body"));
                    return;
                  }
                  left -= part.length;
                  controller.enqueue(part);
                  if (left === 0) controller.close();
                },
              },
              { highWaterMark: 0 },
            );

      const entry: TarEntry =
        linkTarget === undefined
          ? { path, type, mode: mode & 0o7777, size: bodySize, body }
          : { path, type, mode: mode & 0o7777, size: bodySize, linkTarget, body };
      entries += 1;
      const answer = await visit(entry);
      open = false;
      if (bodyFailure !== undefined) return err(bodyFailure);
      const rest = left + pad(bodySize);
      if (!(await bytes.skip(rest))) return err(malformed(bytes.offset, "cut short in a body"));
      if (answer === "stop") break;
    }
    return ok({ entries });
  };

  try {
    const result = await run();
    await bytes.cancel();
    return result;
  } catch (e) {
    await bytes.cancel();
    if (bodyFailure !== undefined) return err(bodyFailure);
    if (bytes.failed) return err(unreadable(e));
    throw e;
  }
}

/** The source through the platform's gzip decoder, each chunk copied onto an ArrayBuffer as it requires. */
function gunzip(source: ReadableStream<Uint8Array>): ReadableStream<Uint8Array> {
  const owned = new TransformStream<Uint8Array, Uint8Array<ArrayBuffer>>({
    transform(chunk, controller) {
      controller.enqueue(new Uint8Array(chunk));
    },
  });
  return source.pipeThrough(owned).pipeThrough(new DecompressionStream("gzip"));
}

/** The zero padding after a body of `size` bytes. */
function pad(size: number): number {
  return (BLOCK - (size % BLOCK)) % BLOCK;
}
