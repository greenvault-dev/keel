// The template's fingerprint: what the migrated template was built from. A run whose fingerprint matches a
// finished template reuses it; any change to an input builds a new one.
import { createHash } from "node:crypto";
import { readdirSync, readFileSync, realpathSync, statSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { InvariantError } from "@keel-kit/result";

/** Bumped when the way a template is built changes, so templates built the old way are not reused. */
const FINGERPRINT_VERSION = "keel-pg-test/1";

const byCodePoint = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

/**
 * Every file below `dir`, as paths relative to it with `/` separators, in code-point order. A symbolic link
 * counts as what it points to, under the link's own path, so a linked migration is hashed like any other;
 * a broken link or a folder that links back into itself is a bug, never silently left out.
 */
function filesBelow(dir: string, base = "", seen: ReadonlySet<string> = new Set()): string[] {
  const here = realpathSync(join(dir, base));
  if (seen.has(here)) {
    throw new InvariantError(`fingerprint folder ${base} links back into itself`);
  }
  const inside = new Set([...seen, here]);
  const out: string[] = [];
  for (const entry of readdirSync(join(dir, base), { withFileTypes: true })) {
    const rel = base === "" ? entry.name : `${base}/${entry.name}`;
    let isDir = entry.isDirectory();
    let isFile = entry.isFile();
    if (entry.isSymbolicLink()) {
      try {
        const target = statSync(join(dir, rel));
        isDir = target.isDirectory();
        isFile = target.isFile();
      } catch {
        throw new InvariantError(`fingerprint input ${rel} is a broken link`);
      }
    }
    if (isDir) out.push(...filesBelow(dir, rel, inside));
    else if (isFile) out.push(rel);
  }
  return out.toSorted(byCodePoint);
}

/**
 * SHA-256 hex over the inputs in order: a file's contents, or every file below a folder with its relative
 * path, and then `extra` (the parts of the options that shape the template, as JSON). Where the files sit on
 * disk does not count, so two checkouts of the same migrations share a template. A missing input is a bug.
 */
export function fingerprintOf(inputs: readonly URL[], extra: unknown): string {
  const hash = createHash("sha256").update(FINGERPRINT_VERSION).update("\0");
  for (const [i, url] of inputs.entries()) {
    if (url.protocol !== "file:") throw new InvariantError("a fingerprint input is a file: URL");
    const path = fileURLToPath(url);
    let isDir: boolean;
    try {
      isDir = statSync(path).isDirectory();
    } catch {
      throw new InvariantError(`fingerprint input ${i} does not exist`);
    }
    hash.update(`input ${i}\0`);
    if (!isDir) {
      hash.update(readFileSync(path)).update("\0");
      continue;
    }
    for (const rel of filesBelow(path)) {
      hash
        .update(`${rel}\0`)
        .update(readFileSync(join(path, rel)))
        .update("\0");
    }
  }
  return hash.update(JSON.stringify(extra) ?? "null").digest("hex");
}
