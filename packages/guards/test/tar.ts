// Builds small tar archives in memory for the tarball tests.

/** One header and body of an archive; type "0" is a regular file. */
export interface TarMember {
  readonly name: string;
  readonly body?: string;
  readonly type?: string;
  readonly prefix?: string;
}

/** A ustar archive of the members, in order, with its two zero end blocks. */
export function tarArchive(members: readonly TarMember[]): Buffer {
  const blocks: Buffer[] = [];
  for (const m of members) {
    const body = Buffer.from(m.body ?? "");
    const header = Buffer.alloc(512);
    header.write(m.name, 0, "utf8");
    header.write("0000644\0", 100);
    header.write(`${body.length.toString(8).padStart(11, "0")}\0`, 124);
    header.write(m.type ?? "0", 156);
    header.write("ustar\0", 257);
    if (m.prefix !== undefined) header.write(m.prefix, 345, "utf8");
    blocks.push(header, body, Buffer.alloc((512 - (body.length % 512)) % 512));
  }
  return Buffer.concat([...blocks, Buffer.alloc(1024)]);
}

/** A ustar archive of regular files, by path. */
export const tar = (entries: Record<string, string>): Buffer =>
  tarArchive(Object.entries(entries).map(([name, body]) => ({ name, body })));
