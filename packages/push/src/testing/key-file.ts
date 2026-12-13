// push/testing/key-file (node, as file-store's FileFailures is): a KeyFileSeam in memory.

import { type ReadFailure, ReadFailures } from "@keel-kit/env";
import { type FileFailure, FileFailures } from "@keel-kit/file-store";
import { err, ok, type Result } from "@keel-kit/result";
import type { KeyFileSeam } from "../key-file.ts";

export interface MemoryKeyFileOptions {
  /** The files present at the start, path to text. */
  files?: Record<string, string>;
  /** false fails every create and write with an io failure (EACCES). Default true. */
  writable?: boolean;
  /** Fails every read with this kind, as a file that exists but cannot be read. */
  unreadable?: Exclude<ReadFailure["kind"], "not_found">;
}

export interface MemoryKeyFile extends KeyFileSeam<FileFailure> {
  /** The files now, path to text. */
  readonly files: Record<string, string>;
}

const denied = (step: "write" | "rename", path: string): Result<never, FileFailure> =>
  err(FileFailures.make("io", "permission denied", { step, code: "EACCES", path }));

export function memoryKeyFile(o: MemoryKeyFileOptions = {}): MemoryKeyFile {
  const files: Record<string, string> = { ...o.files };
  return {
    files,
    read(path) {
      if (o.unreadable !== undefined) return err(ReadFailures.make(o.unreadable, o.unreadable));
      const text = files[path];
      return text === undefined ? err(ReadFailures.make("not_found", "not found")) : ok(text);
    },
    create(path, text) {
      if (o.writable === false) return denied("rename", path);
      if (files[path] !== undefined) return ok("exists");
      files[path] = text;
      return ok("created");
    },
    write(path, text) {
      if (o.writable === false) return denied("write", path);
      files[path] = text;
      return ok();
    },
  };
}
