// Waiting in arrival order: who gets the lock next, and that a waiter who left or died blocks nobody.
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { systemRandom } from "@keel-kit/base";
import { fakeClock } from "@keel-kit/base/testing/clock";
import { afterAll, expect, it } from "vitest";
import { type AcquireOptions, acquire, type LockHandle, tryAcquire } from "../src/index.ts";
import { takeTicket } from "../src/queue.ts";
import { CLOCK_START } from "./support/subject.ts";

const root = mkdtempSync(join(tmpdir(), "keel-file-lock-queue-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));

const inOrder = (path: string, more: Partial<AcquireOptions> = {}): AcquireOptions => ({
  path,
  liveness: { mode: "pid" },
  order: "arrival",
  pollMs: 5,
  ...more,
});

function held(path: string): LockHandle {
  const r = tryAcquire({ path, liveness: { mode: "pid" } });
  if (!r.ok) throw new Error(r.error.message);
  return r.value;
}

it("serves waiters in arrival order, however often each one polls", async () => {
  const path = join(root, "order");
  const lock = held(path);
  const served: number[] = [];
  // The earlier a waiter arrived, the more rarely it looks.
  const waiters = [60, 30, 10, 1].map(async (pollMs, i) => {
    const r = await acquire(inOrder(path, { pollMs }));
    if (!r.ok) throw new Error(r.error.message);
    served.push(i);
    r.value.release();
  });
  lock.release();
  await Promise.all(waiters);
  expect(served).toEqual([0, 1, 2, 3]);
  expect(existsSync(`${path}.queue`)).toBe(false);
});

it("a newcomer does not take a free lock ahead of a waiter", async () => {
  const path = join(root, "newcomer");
  const lock = held(path);
  const served: string[] = [];
  const take = async (name: string, pollMs: number): Promise<void> => {
    const r = await acquire(inOrder(path, { pollMs }));
    if (!r.ok) throw new Error(r.error.message);
    served.push(name);
    r.value.release();
  };
  const waiter = take("waiter", 50);
  lock.release();
  await Promise.all([waiter, take("newcomer", 1)]);
  expect(served).toEqual(["waiter", "newcomer"]);
});

it("an aborted waiter gives up its place", async () => {
  const path = join(root, "aborted");
  const lock = held(path);
  const controller = new AbortController();
  const gone = acquire(inOrder(path, { signal: controller.signal }));
  const next = acquire(inOrder(path));
  controller.abort();
  const left = await gone;
  expect(left.ok ? "ok" : left.error.kind).toBe("aborted");
  lock.release();
  const r = await next;
  expect(r.ok).toBe(true);
  if (r.ok) r.value.release();
});

it("a waiter that stops looking loses its turn and gets its place back when it resumes", async () => {
  const clock = fakeClock({ now: CLOCK_START });
  const o = { path: join(root, "stale"), staleAfterMs: 1000, clock, random: systemRandom };
  const stopped = takeTicket(o);
  const second = takeTicket(o);
  expect(second.first()).toBe(false);
  await clock.advance(1001);
  expect(second.first()).toBe(true);
  expect(stopped.first()).toBe(true);
  expect(second.first()).toBe(false);
  stopped.leave();
  expect(second.first()).toBe(true);
  second.leave();
});
