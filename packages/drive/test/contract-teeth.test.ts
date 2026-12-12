// The contract can fail: each broken driver below breaks one rule, and the case for that rule turns red.
import { isDeepStrictEqual } from "node:util";
import type { CaseContext } from "@keel-kit/contract-kit";
import { err, ok, type Result } from "@keel-kit/result";
import { describe, expect, it } from "vitest";
import {
  type A11yNode,
  type Artifact,
  artifactPath,
  type Condition,
  type DriveFailure,
  DriveFailures,
  type Locator,
  type LogEntry,
  type LogsOptions,
  type TeardownReport,
  type TypeVia,
  unsupported,
} from "../src/index.ts";
import { FakeDriver } from "../src/testing/driver.ts";
import { type DriverSubject, driverContract } from "../src/testing.ts";
import { fakeSubject, SCRATCH, SCREENS } from "./support/screens.ts";

/** Runs one case and returns the labels of the comparisons that failed. */
async function failuresOf(caseName: string, subject: DriverSubject): Promise<string[]> {
  const c = driverContract.cases.find((k) => k.name.startsWith(caseName));
  if (c === undefined) throw new Error(`no case ${caseName}`);
  const failed: string[] = [];
  const cleanups: (() => void | Promise<void>)[] = [];
  const ctx: CaseContext = {
    signal: new AbortController().signal,
    onCleanup: (fn) => {
      cleanups.push(fn);
    },
    equal: (actual, expected, label) => {
      if (!isDeepStrictEqual(actual, expected)) failed.push(label ?? "equal");
    },
  };
  await c.run(subject, ctx);
  for (const fn of cleanups.toReversed()) await fn();
  return failed;
}

function withDriver(driver: FakeDriver): DriverSubject {
  return { ...fakeSubject(), driver };
}

const base = {
  clock: { now: () => 0, setTimeout: () => () => {} },
  scratch: SCRATCH,
  screens: SCREENS,
};

class FakesTree extends FakeDriver {
  override async tree(): Promise<Result<A11yNode, DriveFailure>> {
    return ok({ role: "main" });
  }
}

class ShotOutside extends FakeDriver {
  override async shot(): Promise<Result<Artifact, DriveFailure>> {
    return ok({ kind: "screenshot", path: "/elsewhere/shot.png", mime: "image/png" });
  }
}

class BareTimeout extends FakeDriver {
  override async wait(c: Condition): Promise<Result<{ elapsedMs: number }, DriveFailure>> {
    return err(
      DriveFailures.make("WAIT_TIMEOUT", `timed out on ${c.kind}`, { hint: "wait longer" }),
    );
  }
}

class CloseTwice extends FakeDriver {
  override async close(): Promise<TeardownReport> {
    await super.close();
    return { items: [{ what: "session", outcome: "stopped" }], complete: true };
  }
}

/** Closes like the fake, but eval, a verb late in the list, still answers. */
class EvalAfterClose extends FakeDriver {
  override async eval(): Promise<Result<unknown, DriveFailure>> {
    return ok(42);
  }
}

/** Closes like the fake, but eval, inside capabilities, answers UNSUPPORTED after close. */
class EvalUnsupportedAfterClose extends FakeDriver {
  override async eval(js: string): Promise<Result<unknown, DriveFailure>> {
    if ((await this.state()).closed) return unsupported("eval", this);
    return super.eval(js);
  }
}

/** Writes every shot to the path its name gives, so a later shot overwrites an earlier one. */
class ShotOverwrites extends FakeDriver {
  override async shot(name?: string): Promise<Result<Artifact, DriveFailure>> {
    const path = artifactPath(SCRATCH, name ?? "shot-1", "png");
    return path.ok ? ok({ kind: "screenshot", path: path.value, mime: "image/png" }) : path;
  }
}

class NoLogs extends FakeDriver {
  override async logs(): Promise<Result<LogEntry[], DriveFailure>> {
    return ok([]);
  }
}

class IgnoresSinceMark extends FakeDriver {
  override async logs(o?: LogsOptions): Promise<Result<LogEntry[], DriveFailure>> {
    return super.logs(o?.level === undefined ? undefined : { level: o.level });
  }
}

class TypeSkipsUnit extends FakeDriver {
  override async type(
    _text: string,
    _o?: { readonly into?: Locator; readonly replace?: boolean; readonly via?: TypeVia },
  ): Promise<Result<{ value?: string }, DriveFailure>> {
    return err(DriveFailures.make("TARGET_NOT_FOUND", "no match", { hint: "run tree" }));
  }
}

class BadTimeoutTimesOut extends FakeDriver {
  override async wait(
    c: Condition,
    o?: { readonly timeoutMs?: number },
  ): Promise<Result<{ elapsedMs: number }, DriveFailure>> {
    if ((o?.timeoutMs ?? 0) < 0 || Number.isNaN(o?.timeoutMs)) {
      return err(DriveFailures.make("WAIT_TIMEOUT", `timed out on ${c.kind}`, { hint: "h" }));
    }
    return super.wait(c, o);
  }
}

describe("driverContract catches a broken driver", () => {
  it("a verb outside capabilities that fakes a result", async () => {
    const d = new FakesTree({ ...base, capabilities: ["open"] });
    expect(await failuresOf("every verb outside capabilities", withDriver(d))).toContain(
      "tree: kind",
    );
  });

  it("a shot outside scratch", async () => {
    const d = new ShotOutside(base);
    const failed = await failuresOf("shot writes only inside scratch", withDriver(d));
    expect(failed).toContain("/elsewhere/shot.png inside scratch");
  });

  it("a timeout that names nothing", async () => {
    const d = new BareTimeout(base);
    const failed = await failuresOf("wait fails with WAIT_TIMEOUT", withDriver(d));
    expect(failed).toContain("details name the condition");
  });

  it("a close that stops twice", async () => {
    const d = new CloseTwice(base);
    expect(await failuresOf("close is idempotent", withDriver(d))).toContain(
      "second close stops nothing",
    );
  });

  it("a verb other than the first that still answers after close", async () => {
    const d = new EvalAfterClose(base);
    expect(await failuresOf("close is idempotent", withDriver(d))).toEqual([
      "eval after close fails as USAGE",
    ]);
  });

  it("a verb inside capabilities that answers UNSUPPORTED after close", async () => {
    const d = new EvalUnsupportedAfterClose(base);
    expect(await failuresOf("close is idempotent", withDriver(d))).toEqual([
      "eval after close fails as USAGE",
    ]);
  });

  it("a shot that overwrites an earlier one", async () => {
    const d = new ShotOverwrites(base);
    const failed = await failuresOf("shot writes only inside scratch", withDriver(d));
    expect(failed).toContain("shot(contract-shot) again refused as USAGE");
    expect(failed).toContain("shot(shot-1.png) again refused as USAGE");
  });

  it("logs that return nothing, so marks and sinceMark go untested", async () => {
    const d = new NoLogs(base);
    expect(await failuresOf("logs and requests hand out rising marks", withDriver(d))).toContain(
      "logs: entries to filter (give produce)",
    );
  });

  it("logs that ignore sinceMark", async () => {
    const d = new IgnoresSinceMark(base);
    expect(await failuresOf("logs and requests hand out rising marks", withDriver(d))).toContain(
      "logs: nothing after the last mark",
    );
  });

  it("type that takes a point in a unit the target lacks", async () => {
    const d = new TypeSkipsUnit(base);
    expect(await failuresOf("a bare X,Y is refused", withDriver(d))).toContain(
      "type at pt: refused",
    );
  });

  it("wait that answers a bad timeout with anything but USAGE", async () => {
    const d = new BadTimeoutTimesOut(base);
    expect(await failuresOf("wait refuses a negative", withDriver(d))).toContain(
      "timeout -1: refused",
    );
  });

  it("the fake itself passes the same cases", async () => {
    for (const c of driverContract.cases) {
      const s = fakeSubject();
      expect(await failuresOf(c.name, s), c.name).toEqual([]);
    }
  });
});
