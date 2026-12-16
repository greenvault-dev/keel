import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { systemClock } from "@keel-kit/base";
import { keySegment } from "@keel-kit/base/paths";
import { fakeClock } from "@keel-kit/base/testing/clock";
import { tryAcquire } from "@keel-kit/file-lock";
import { isInvariantError } from "@keel-kit/result";
import { describe, expect, it } from "vitest";
import { PS_ARGS } from "../src/index.ts";
import {
  claimLease,
  currentLease,
  LEASE_MUTEX_WAIT_MS,
  MAX_LEASE_MINUTES,
  releaseLease,
  requireLease,
} from "../src/lease.ts";
import { type FakeExec, fakeExec } from "../src/testing/exec.ts";
import { scratchDir } from "./support.ts";

const MIN = 60_000;

function setup(): {
  stateDir: string;
  clock: ReturnType<typeof fakeClock>;
  alive: Set<number>;
  isAlive: (pid: number) => boolean;
  exec: FakeExec;
} {
  const alive = new Set([100, 200, process.pid]);
  const stateDir = scratchDir("proc-lease-");
  return {
    stateDir,
    clock: fakeClock({ now: 1_000_000 }),
    alive,
    isAlive: (pid) => alive.has(pid),
    // No process table: a lease taken without ownerPid is owned by this process.
    exec: fakeExec(),
  };
}

const leaseFile = (stateDir: string): string =>
  join(stateDir, "leases", `${keySegment("phone-1")}.json`);

const base = { device: "phone-1", minutes: 10, reason: "measure" } as const;

describe("claimLease", () => {
  it("does not renew a caller-bound lease from another owner using the same label", async () => {
    const opts = { ...setup(), ...base, holder: "unit", bindOwner: true };
    expect((await claimLease({ ...opts, ownerPid: 100 })).ok).toBe(true);
    expect(await claimLease({ ...opts, ownerPid: 200 })).toMatchObject({
      error: { kind: "lease_held" },
    });
    expect(await claimLease({ ...opts, external: true })).toMatchObject({
      error: { kind: "lease_held" },
    });
  });

  it("gives the device to the first holder and refuses the next with holder and until", async () => {
    const s = setup();
    const a = await claimLease({ ...base, holder: "a", ownerPid: 100, ...s });
    expect(a.ok && a.value).toMatchObject({
      holder: "a",
      until: 1_000_000 + 10 * MIN,
      ownerPid: 100,
      startedAt: 1_000_000,
    });
    const b = await claimLease({ ...base, holder: "b", ownerPid: 200, ...s });
    expect(b.ok ? b : b.error).toMatchObject({
      kind: "lease_held",
      holder: "a",
      until: 1_000_000 + 10 * MIN,
    });
  });

  it.each<[string, (s: ReturnType<typeof setup>) => unknown]>([
    ["expired", (s) => s.clock.advance(10 * MIN)],
    ["held by a dead owner", (s) => s.alive.delete(100)],
  ])("replaces a lease that is %s", async (_name, change) => {
    const s = setup();
    await claimLease({ ...base, holder: "a", ownerPid: 100, ...s });
    await change(s);
    const b = await claimLease({ ...base, holder: "b", ownerPid: 200, ...s });
    expect(b.ok && b.value.holder).toBe("b");
  });

  it("ends a lease taken without ownerPid when the session owner dies", async () => {
    const s = setup();
    const ps = `100 1 100 claude\n${process.pid} 100 ${process.pid} node cli.js\n`;
    const exec = fakeExec({ [["ps", ...PS_ARGS].join(" ")]: { stdout: ps } });
    const a = await claimLease({ ...base, holder: "a", ...s, exec });
    expect(a.ok && a.value.ownerPid).toBe(100);
    expect((await claimLease({ ...base, holder: "b", ...s })).ok).toBe(false);
    s.alive.delete(100);
    const b = await claimLease({ ...base, holder: "b", ownerPid: 200, ...s });
    expect(b.ok && b.value.holder).toBe("b");
  });

  it("honours an external lease whose recorded owner is dead", async () => {
    const s = setup();
    const lease = { ...base, holder: "a person", until: 1_000_000 + 10 * 60_000 };
    mkdirSync(join(s.stateDir, "leases"));
    writeFileSync(
      leaseFile(s.stateDir),
      JSON.stringify({ ...lease, external: true, ownerPid: 4242, startedAt: 1_000_000 }),
    );
    const b = await claimLease({ ...base, holder: "b", ...s });
    expect(b.ok ? "ok" : b.error.kind).toBe("lease_held");
  });

  it("gives the device to exactly one of two holders claiming at once", async () => {
    const s = { ...setup(), clock: systemClock() };
    const results = await Promise.all(
      ["a", "b"].map((holder) => claimLease({ ...base, holder, external: true, ...s })),
    );
    expect(results.map((r) => (r.ok ? "ok" : r.error.kind)).toSorted()).toEqual([
      "lease_held",
      "ok",
    ]);
  });

  it("waits for the lease mutex and gives up while another call holds it", async () => {
    const s = setup();
    mkdirSync(join(s.stateDir, "leases"));
    const mutex = tryAcquire({
      path: join(s.stateDir, "leases", `${keySegment("phone-1")}.lock`),
      liveness: { mode: "pid" },
    });
    if (!mutex.ok) throw new Error(mutex.error.message);
    const claim = claimLease({ ...base, holder: "a", ...s });
    const release = releaseLease(
      { device: "phone-1", holder: "a", reason: "", until: 0, external: true, startedAt: 0 },
      s.stateDir,
      s,
    );
    await s.clock.advance(LEASE_MUTEX_WAIT_MS);
    const kinds = [await claim, await release].map((r) => (r.ok ? "ok" : r.error.kind));
    mutex.value.release();
    expect(kinds).toEqual(["state_unreadable", "state_unreadable"]);
    expect((await claimLease({ ...base, holder: "a", ...s })).ok).toBe(true);
  });

  it.each([MAX_LEASE_MINUTES + 1, 1e306, Number.POSITIVE_INFINITY, 0, -1])(
    "refuses a lease of %s minutes before it writes anything",
    async (minutes) => {
      const s = setup();
      const caught = await claimLease({ ...base, holder: "a", ...s, minutes }).then(
        () => undefined,
        (e: unknown) => e,
      );
      expect(isInvariantError(caught)).toBe(true);
      expect((await claimLease({ ...base, holder: "b", ...s })).ok).toBe(true);
    },
  );

  it("refuses an empty device name before it writes anything", async () => {
    const s = setup();
    const caught = await claimLease({ ...base, device: "", holder: "a", ...s }).then(
      () => undefined,
      (e: unknown) => e,
    );
    expect([isInvariantError(caught), String(caught)]).toEqual([
      true,
      expect.stringContaining("a lease needs a device name"),
    ]);
    expect(existsSync(join(s.stateDir, "leases", "_.json"))).toBe(false);
  });

  it("honours an external lease until it ends, whoever is alive", async () => {
    const s = setup();
    await claimLease({ ...base, holder: "a person", external: true, ownerPid: 100, ...s });
    s.alive.clear();
    const b = await claimLease({ ...base, holder: "b", ...s });
    expect(b.ok ? "ok" : b.error.kind).toBe("lease_held");
    expect((await currentLease("phone-1", s.stateDir, s))?.ownerPid).toBeUndefined();
  });

  it("renews the same holder's lease and keeps its start", async () => {
    const s = setup();
    await claimLease({ ...base, holder: "a", ownerPid: 100, ...s });
    await s.clock.advance(MIN);
    const again = await claimLease({ ...base, holder: "a", ownerPid: 100, minutes: 5, ...s });
    expect(again.ok && [again.value.startedAt, again.value.until]).toEqual([
      1_000_000,
      1_000_000 + 6 * MIN,
    ]);
  });

  it("leaves a lease file it cannot read alone", async () => {
    const s = setup();
    await claimLease({ ...base, holder: "a", ...s });
    writeFileSync(leaseFile(s.stateDir), "{");
    const b = await claimLease({ ...base, holder: "b", ...s });
    expect(b.ok ? "ok" : b.error.kind).toBe("state_unreadable");
    const required = await requireLease("phone-1", "b", s.stateDir, s);
    expect(required.ok ? "ok" : required.error.kind).toBe("state_unreadable");
  });
});

describe("releaseLease and requireLease", () => {
  it("releases only its own lease", async () => {
    const s = setup();
    const a = await claimLease({ ...base, holder: "a", ownerPid: 100, ...s });
    if (!a.ok) throw new Error(a.error.message);
    await s.clock.advance(10 * MIN);
    const b = await claimLease({ ...base, holder: "b", ownerPid: 200, ...s });
    expect((await releaseLease(a.value, s.stateDir, s)).ok).toBe(true);
    expect((await currentLease("phone-1", s.stateDir, s))?.holder).toBe("b");
    if (b.ok) expect((await releaseLease(b.value, s.stateDir, s)).ok).toBe(true);
    expect(await currentLease("phone-1", s.stateDir, s)).toBeUndefined();
  });

  it.each<[string, string | undefined, string]>([
    ["no lease", undefined, "no_lease"],
    ["another holder's lease", "b", "lease_held"],
    ["its own lease", "a", "ok"],
  ])("reports %s", async (_name, holder, outcome) => {
    const s = setup();
    if (holder !== undefined) await claimLease({ ...base, holder, ...s });
    const r = await requireLease("phone-1", "a", s.stateDir, s);
    expect(r.ok ? "ok" : r.error.kind).toBe(outcome);
  });
});
