import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { isInvariantError } from "@keel-kit/result";
import { afterAll, expect, it } from "vitest";
import { errnoOf, LockFailures } from "../src/failures.ts";
import {
  describeHolder,
  type LockHolder,
  type LockOptions,
  readHolder,
  tryAcquire,
} from "../src/index.ts";
import { fakeProbe } from "../src/testing/probe.ts";

const root = mkdtempSync(join(tmpdir(), "keel-file-lock-unit-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));

const H: LockHolder = {
  pid: 123,
  host: "box",
  instanceId: "i",
  startedAt: Date.UTC(2026, 0, 2, 3, 4, 5),
  token: "t",
};

it("describeHolder names pid, host, start and label", () => {
  expect(describeHolder({ ...H, label: "deploy to host-a" })).toBe(
    "pid 123 on box since 2026-01-02T03:04:05.000Z, deploy to host-a",
  );
});

it("describeHolder names the child and survives a start outside the date range", () => {
  expect(describeHolder({ ...H, childPid: 456, startedAt: 1e20 })).toBe(
    "pid 123 (child 456) on box since 100000000000000000000",
  );
});

it("readHolder gives undefined for a missing lock and a garbled record", () => {
  const dir = join(root, "garbled");
  mkdirSync(dir);
  writeFileSync(join(dir, "holder.json"), "{");
  expect([readHolder(join(root, "missing")), readHolder(dir)]).toEqual([undefined, undefined]);
});

it("readHolder keeps a record that carries fields from a later release", () => {
  const dir = join(root, "later");
  mkdirSync(dir);
  writeFileSync(join(dir, "holder.json"), JSON.stringify({ ...H, heartbeatAt: 5 }));
  expect(readHolder(dir)).toEqual(H);
});

it("contended carries the holder on the wire, unusable its errno", () => {
  const contended = LockFailures.make("contended", "held", { holder: H });
  expect(LockFailures.schema.parse(LockFailures.toWire(contended))).toEqual({
    kind: "contended",
    message: "held",
    holder: H,
  });
  expect(LockFailures.kinds).toEqual(["contended", "unusable", "aborted"]);
});

it("errnoOf maps the closed set and folds everything else into other", () => {
  const codes = ["EACCES", "EROFS", "ENOSPC", "ENOTDIR", "EPERM", "EIO", "EMFILE", undefined];
  expect(codes.map((code) => errnoOf({ code }))).toEqual([
    "EACCES",
    "EROFS",
    "ENOSPC",
    "ENOTDIR",
    "EPERM",
    "EIO",
    "other",
    "other",
  ]);
});

const probe = fakeProbe();
const bad: readonly [string, Partial<LockOptions>][] = [
  ["a relative path", { path: "relative/lock" }],
  ["a URL as label", { label: "https://host.example/path" }],
  ["a label with a line break", { label: "a\nb" }],
  ["a zero staleAfterMs", { liveness: { mode: "progress", staleAfterMs: 0 } }],
  [
    "an autoHeartbeatMs not below staleAfterMs",
    { liveness: { mode: "progress", staleAfterMs: 1_000, autoHeartbeatMs: 1_000 } },
  ],
  ["a negative orphanAfterMs", { orphanAfterMs: -1 }],
  ["a fractional pid", { pid: 1.5 }],
];

for (const [name, over] of bad) {
  it(`tryAcquire rejects ${name} as a bug`, () => {
    const o: LockOptions = {
      path: join(root, "bad"),
      liveness: { mode: "pid" },
      ...probe,
      ...over,
    };
    let thrown: unknown;
    try {
      tryAcquire(o);
    } catch (e) {
      thrown = e;
    }
    expect(isInvariantError(thrown)).toBe(true);
  });
}
