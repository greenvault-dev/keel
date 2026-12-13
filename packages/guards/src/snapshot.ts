// The snapshot gate: a committed text file that a test compares against. Updating is explicit
// (KEEL_SNAPSHOT_UPDATE=1), and CI refuses any update, so a drift can never be accepted by the run that found it.
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { errorCode } from "@keel-kit/base";
import {
  defineFailures,
  err,
  type FailureOf,
  type Failures,
  ok,
  type Result,
} from "@keel-kit/result";
import { z } from "zod";

export const SnapshotFailures: Failures<{
  drift: { path: string; diff: string };
  missing: { path: string };
  update_in_ci: { path: string };
  unreadable: { path: string; reason: string };
  unwritable: { path: string; reason: string };
}> = defineFailures({
  drift: z.object({ path: z.string(), diff: z.string() }),
  missing: z.object({ path: z.string() }),
  update_in_ci: z.object({ path: z.string() }),
  unreadable: z.object({ path: z.string(), reason: z.string() }),
  unwritable: z.object({ path: z.string(), reason: z.string() }),
});
export type SnapshotFailure = FailureOf<typeof SnapshotFailures>;

export const SNAPSHOT_UPDATE_ENV = "KEEL_SNAPSHOT_UPDATE";

export interface SnapshotFlags {
  readonly update: boolean;
  readonly ci: boolean;
}

/**
 * `KEEL_SNAPSHOT_UPDATE=1` asks for an update. `CI` set to anything other than empty, `0` or `false` (any case)
 * marks a CI run, which refuses any update: CI services set `true`, `1` or their own name.
 */
export function snapshotFlags(env: Readonly<Record<string, string | undefined>>): SnapshotFlags {
  const ci = (env["CI"] ?? "").trim().toLowerCase();
  return {
    update: env[SNAPSHOT_UPDATE_ENV] === "1",
    ci: ci !== "" && ci !== "0" && ci !== "false",
  };
}

const MAX_DIFF_LINES = 200;

/** A line diff of two texts: unchanged lines with two spaces, removed with "- ", added with "+ ". */
function lineDiff(expected: string, actual: string): string {
  const a = expected.split("\n");
  const b = actual.split("\n");
  // Trim the common head and tail, then an LCS table over the rest.
  let head = 0;
  while (head < a.length && head < b.length && a[head] === b[head]) head++;
  let tail = 0;
  while (
    tail < a.length - head &&
    tail < b.length - head &&
    a[a.length - 1 - tail] === b[b.length - 1 - tail]
  )
    tail++;
  const x = a.slice(head, a.length - tail);
  const y = b.slice(head, b.length - tail);
  const out: string[] = [];
  if (x.length * y.length > 4_000_000) {
    for (const line of x) out.push(`- ${line}`);
    for (const line of y) out.push(`+ ${line}`);
  } else {
    const table: number[][] = Array.from({ length: x.length + 1 }, () =>
      Array.from({ length: y.length + 1 }, () => 0),
    );
    for (let i = x.length - 1; i >= 0; i--) {
      const row = table[i] ?? [];
      const below = table[i + 1] ?? [];
      for (let j = y.length - 1; j >= 0; j--) {
        row[j] = x[i] === y[j] ? (below[j + 1] ?? 0) + 1 : Math.max(below[j] ?? 0, row[j + 1] ?? 0);
      }
    }
    let i = 0;
    let j = 0;
    while (i < x.length || j < y.length) {
      if (i < x.length && j < y.length && x[i] === y[j]) {
        out.push(`  ${x[i]}`);
        i++;
        j++;
      } else if (
        i < x.length &&
        (j === y.length || (table[i + 1]?.[j] ?? 0) >= (table[i]?.[j + 1] ?? 0))
      ) {
        out.push(`- ${x[i]}`);
        i++;
      } else {
        out.push(`+ ${y[j]}`);
        j++;
      }
    }
  }
  const header = `@@ from line ${head + 1} @@`;
  const lines =
    out.length > MAX_DIFF_LINES
      ? [...out.slice(0, MAX_DIFF_LINES), `… ${out.length - MAX_DIFF_LINES} more line(s)`]
      : out;
  return [header, ...lines].join("\n");
}

/** The error code of a file-system error (`EACCES`, `EISDIR`), or "other". */
function reasonOf(error: unknown): string {
  return errorCode(error) ?? "other";
}

/** The snapshot text, `undefined` when there is no file, or the reason it cannot be read. */
function readIfPresent(path: string): { text: string | undefined } | { reason: string } {
  try {
    return { text: readFileSync(path, "utf8") };
  } catch (error) {
    const reason = reasonOf(error);
    return reason === "ENOENT" ? { text: undefined } : { reason };
  }
}

/**
 * Writes by temp file and rename; returns the reason on failure, with the temp file removed. Stays here, as in
 * consumer-check's link state, until the file-store package owns the atomic write.
 */
function write(path: string, text: string): string | undefined {
  const temp = `${path}.${process.pid}.tmp`;
  try {
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(temp, text);
    renameSync(temp, path);
    return undefined;
  } catch (error) {
    try {
      rmSync(temp, { force: true });
    } catch {
      // Best effort: the temp file may never have been created.
    }
    return reasonOf(error);
  }
}

/**
 * Compares `actual` with the snapshot at `path`. Without `update`, a missing file or a difference is a failure.
 * With `update`, the file is written (by temp file and rename) unless `ci` is set, which refuses any update.
 */
export function compareSnapshot(o: {
  readonly path: string;
  readonly actual: string;
  readonly update: boolean;
  readonly ci: boolean;
}): Result<{ written: boolean }, SnapshotFailure> {
  if (o.update && o.ci) {
    return err(
      SnapshotFailures.make("update_in_ci", `snapshot updates are refused in CI: ${o.path}`, {
        path: o.path,
      }),
    );
  }
  const read = readIfPresent(o.path);
  if ("reason" in read) {
    return err(
      SnapshotFailures.make("unreadable", `cannot read the snapshot at ${o.path}`, {
        path: o.path,
        reason: read.reason,
      }),
    );
  }
  const expected = read.text;
  if (expected === o.actual) return ok({ written: false });
  if (o.update) {
    const reason = write(o.path, o.actual);
    if (reason !== undefined) {
      return err(
        SnapshotFailures.make("unwritable", `cannot write the snapshot at ${o.path}`, {
          path: o.path,
          reason,
        }),
      );
    }
    return ok({ written: true });
  }
  if (expected === undefined) {
    return err(
      SnapshotFailures.make(
        "missing",
        `no snapshot at ${o.path}; run with ${SNAPSHOT_UPDATE_ENV}=1 to write it`,
        {
          path: o.path,
        },
      ),
    );
  }
  return err(
    SnapshotFailures.make(
      "drift",
      `snapshot ${o.path} differs; review, then run with ${SNAPSHOT_UPDATE_ENV}=1`,
      {
        path: o.path,
        diff: lineDiff(expected, o.actual),
      },
    ),
  );
}
