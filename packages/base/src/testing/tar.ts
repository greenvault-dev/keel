// Fixture tar archives built in memory, for tests of anything that reads one: well-formed members and the
// hostile ones a reader must refuse.
import { invariant } from "@keel-kit/result";

/** One header and body of an archive, written as given: no path is checked. */
export interface TarMember {
  /** The header's name field, at most 100 bytes. */
  readonly name: string;
  readonly body?: string | Uint8Array;
  /** The typeflag: "0" a file (default), "5" a directory, "2" a symlink, "1" a hardlink, "x" pax, "L" GNU long name. */
  readonly type?: string;
  /** The ustar prefix field, at most 155 bytes. */
  readonly prefix?: string;
  /** Permission bits; default 0o644. */
  readonly mode?: number;
  /** The link name field: a symlink's or hardlink's target, at most 100 bytes. */
  readonly link?: string;
  /** The size field; default the body's length. A larger value makes the archive end inside the body. */
  readonly size?: number;
  /** Writes a wrong header checksum. */
  readonly badChecksum?: boolean;
}

const encoder = new TextEncoder();

function put(header: Uint8Array, at: number, length: number, text: string, what: string): void {
  const bytes = encoder.encode(text);
  invariant(bytes.length <= length, `tar fixture: ${what} is longer than ${length} bytes`);
  header.set(bytes, at);
}

const octal = (n: number, width: number): string => `${n.toString(8).padStart(width - 1, "0")}\0`;

/** The 512-byte header of one member, with its checksum. */
function headerOf(m: TarMember, bodyLength: number): Uint8Array {
  const header = new Uint8Array(512);
  put(header, 0, 100, m.name, "name");
  put(header, 100, 8, octal(m.mode ?? 0o644, 8), "mode");
  put(header, 108, 8, octal(0, 8), "uid");
  put(header, 116, 8, octal(0, 8), "gid");
  put(header, 124, 12, octal(m.size ?? bodyLength, 12), "size");
  put(header, 136, 12, octal(0, 12), "mtime");
  put(header, 156, 1, m.type ?? "0", "type");
  if (m.link !== undefined) put(header, 157, 100, m.link, "link");
  put(header, 257, 6, "ustar\0", "magic");
  put(header, 263, 2, "00", "version");
  if (m.prefix !== undefined) put(header, 345, 155, m.prefix, "prefix");
  header.fill(0x20, 148, 156);
  let sum = 0;
  for (const b of header) sum += b;
  put(
    header,
    148,
    8,
    `${(m.badChecksum === true ? sum + 1 : sum).toString(8).padStart(6, "0")}\0 `,
    "checksum",
  );
  return header;
}

/** A ustar archive of the members, in order, with its two zero end blocks. */
export function tarArchive(members: readonly TarMember[]): Uint8Array<ArrayBuffer> {
  const blocks: Uint8Array[] = [];
  for (const m of members) {
    const body =
      typeof m.body === "string" ? encoder.encode(m.body) : (m.body ?? new Uint8Array(0));
    blocks.push(headerOf(m, body.length), body, new Uint8Array((512 - (body.length % 512)) % 512));
  }
  blocks.push(new Uint8Array(1024));
  const out = new Uint8Array(blocks.reduce((n, b) => n + b.length, 0));
  let at = 0;
  for (const b of blocks) {
    out.set(b, at);
    at += b.length;
  }
  return out;
}

/** A ustar archive of regular files, by path. */
export const tar = (entries: Readonly<Record<string, string>>): Uint8Array<ArrayBuffer> =>
  tarArchive(Object.entries(entries).map(([name, body]) => ({ name, body })));

/** A pax extended header member (type "x") holding the records, each length-prefixed as pax requires. */
export function paxMember(records: Readonly<Record<string, string>>): TarMember {
  let body = "";
  for (const [key, value] of Object.entries(records)) {
    const rest = ` ${key}=${value}\n`;
    const restBytes = encoder.encode(rest).length;
    let length = restBytes + 1;
    while (String(length).length + restBytes !== length) length += 1;
    body += `${length}${rest}`;
  }
  return { name: "PaxHeader", type: "x", body };
}

/** A GNU long-name member (type "L", or "K" for a long link name) for the member that follows it. */
export const gnuLongName = (name: string, type: "L" | "K" = "L"): TarMember => ({
  name: "././@LongLink",
  type,
  body: `${name}\0`,
});

/** The bytes as a stream of chunks of `chunkSize` (default 100), so a reader meets every boundary. */
export function tarStream(bytes: Uint8Array, chunkSize = 100): ReadableStream<Uint8Array> {
  let at = 0;
  return new ReadableStream<Uint8Array>({
    pull(controller) {
      if (at >= bytes.length) {
        controller.close();
        return;
      }
      controller.enqueue(bytes.slice(at, at + chunkSize));
      at += chunkSize;
    },
  });
}
