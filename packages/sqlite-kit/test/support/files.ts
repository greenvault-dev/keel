import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import type { FailureBase, Result } from "@keel-kit/result";
import { afterEach } from "vitest";
import { type OpenOptions, openDatabase } from "../../src/index.ts";

const dirs: string[] = [];
const open: DatabaseSync[] = [];

afterEach(() => {
  for (const db of open.splice(0)) if (db.isOpen) db.close();
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

/** A fresh folder under the OS temp dir, removed after the test with every connection tracked here. */
export function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "sqlite-kit-"));
  dirs.push(dir);
  return dir;
}

/** Closes the connection after the test. */
export function track<D extends DatabaseSync>(db: D): D {
  open.push(db);
  return db;
}

export const DEFAULTS: Omit<OpenOptions, "path"> = {
  busyTimeoutMs: 5_000,
  synchronous: "NORMAL",
  foreignKeys: true,
};

/** Opens `name` in `dir` (a new temp dir by default) and fails the test on a failure. */
export function openFile(o?: Partial<OpenOptions>): DatabaseSync {
  const path = o?.path ?? join(tempDir(), "app.db");
  return track(unwrap(openDatabase({ ...DEFAULTS, ...o, path })));
}

export function unwrap<T, E extends FailureBase>(r: Result<T, E>): T {
  if (!r.ok) throw new Error(`expected ok, got ${r.error.kind}: ${r.error.message}`);
  return r.value;
}

export function failure<T, E extends FailureBase>(r: Result<T, E>): E {
  if (r.ok) throw new Error("expected a failure");
  return r.error;
}

/** The single value of a one-column query. */
export function scalar(db: DatabaseSync, sql: string): unknown {
  const row = db.prepare(sql).get();
  return row === undefined ? undefined : Object.values(row)[0];
}

/** The SQLite primary result code number a thrown node:sqlite error carries. */
export function errcodeOf(fn: () => unknown): number | undefined {
  try {
    fn();
  } catch (error) {
    const code: unknown =
      typeof error === "object" && error !== null ? Reflect.get(error, "errcode") : undefined;
    return typeof code === "number" ? code & 0xff : undefined;
  }
  return undefined;
}
