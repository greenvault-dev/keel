// Scratch directories under the OS temp folder, removed after each test file, and a look at what a
// write left on disk.
import { mkdtempSync, rmSync } from "node:fs";
import { readdir, readFile, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { errorCode } from "@keel-kit/base";
import { nodeAtomicFs } from "../../src/index.ts";
import type { AtomicFsSubject } from "../../src/testing.ts";

const made: string[] = [];

/** A fresh empty directory; call removeScratch from afterAll. */
export function scratchDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "file-store-"));
  made.push(dir);
  return dir;
}

export function removeScratch(): void {
  for (const dir of made.splice(0)) rmSync(dir, { recursive: true, force: true });
}

export async function inspect(path: string): Promise<{ data: string; mode: number } | undefined> {
  try {
    const [data, s] = await Promise.all([readFile(path, "utf8"), stat(path)]);
    return { data, mode: s.mode & 0o777 };
  } catch (thrown) {
    if (errorCode(thrown) === "ENOENT") return undefined;
    throw thrown;
  }
}

export async function list(dir: string): Promise<string[]> {
  return (await readdir(dir)).toSorted();
}

export function nodeSubject(): AtomicFsSubject {
  const dir = scratchDir();
  return { fs: nodeAtomicFs, dir, inspect, list: () => list(dir) };
}
