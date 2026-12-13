// releaseByToken on its own: the options it rejects as bugs, and the events it logs.
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fakeClock } from "@keel-kit/base/testing/clock";
import { memoryLogger } from "@keel-kit/log/testing/logger";
import { isInvariantError } from "@keel-kit/result";
import { afterAll, expect, it } from "vitest";
import { type ReleaseOptions, releaseByToken, tryAcquire } from "../src/index.ts";
import { fakeProbe } from "../src/testing/probe.ts";
import { CLOCK_START } from "./support/subject.ts";

const root = mkdtempSync(join(tmpdir(), "keel-file-lock-release-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));

it.each<[string, string, string, ReleaseOptions]>([
  ["a relative path", "relative/lock", "canary-token", {}],
  ["an empty token", join(root, "bad"), "", {}],
  ["a zero orphanAfterMs", join(root, "bad"), "canary-token", { orphanAfterMs: 0 }],
])("releaseByToken rejects %s as a bug", (_name, path, token, o) => {
  let thrown: unknown;
  try {
    releaseByToken(path, token, o);
  } catch (e) {
    thrown = e;
  }
  expect(isInvariantError(thrown)).toBe(true);
});

it("a release by token that meets a busy reclaim mutex logs that it was deferred", () => {
  const path = join(root, "deferred");
  const clock = fakeClock({ now: CLOCK_START });
  const held = tryAcquire({ path, liveness: { mode: "pid" }, ...fakeProbe(), clock });
  if (!held.ok) throw new Error(held.error.message);
  mkdirSync(`${path}.reclaim`);
  const logger = memoryLogger();
  // The mutex's file time is real time, ahead of the fake clock: it reads as young, never as stale.
  const r = releaseByToken(path, held.value.token, { clock, logger });
  expect(r).toEqual({ ok: true, value: "deferred" });
  expect(logger.lines.map((l) => [l.level, l.event, l.reason])).toEqual([
    ["warn", "file_lock.release_deferred", "busy"],
  ]);
});
