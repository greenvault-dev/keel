import { fileURLToPath } from "node:url";
import { isInvariantError } from "@keel-kit/result";
import { describe, expect, it } from "vitest";
import { killGroup } from "../src/index.ts";
import { clock, exists, NO_SUCH_PGID, readAll, start, until } from "./support.ts";

const FIXTURE = fileURLToPath(new URL("./fixtures/refuse-own-group.ts", import.meta.url));

const thrown = async (p: Promise<unknown>): Promise<unknown> =>
  p.then(
    () => undefined,
    (e: unknown) => e,
  );

describe("killGroup refuses before it signals", () => {
  it.each([0, 1, -1, -42, 1.5, Number.NaN, Number.POSITIVE_INFINITY])("pgid %s", async (pgid) => {
    expect(isInvariantError(await thrown(killGroup(pgid, { graceMs: 0, clock })))).toBe(true);
  });
  it("its own group, a group it leads and its parent's group (in a contained child)", async () => {
    // `; exit $?` keeps the shell from exec'ing node, so node's parent is the shell that leads the group.
    const script = `"${process.execPath}" --conditions=keel-source "${FIXTURE}"; exit $?`;
    const child = start("sh", ["-c", script], {
      stdio: ["ignore", "pipe", "inherit"],
    });
    const out = await readAll(child.stdout);
    expect([(await child.exited).code, out]).toEqual([0, "[true,true,true]\n"]);
  });
  it("a negative grace", async () => {
    const child = start("sleep", ["5"], { stdio: "ignore" });
    expect(isInvariantError(await thrown(killGroup(child.pgid, { graceMs: -1, clock })))).toBe(
      true,
    );
    expect(exists(child.pid)).toBe(true);
  });
});

describe("killGroup", () => {
  it("leaves a group that does not exist alone", async () => {
    expect(await killGroup(NO_SUCH_PGID, { graceMs: 0, clock })).toStrictEqual({
      killed: false,
      escalated: false,
    });
  });

  it("stops the whole group with TERM", async () => {
    const child = start("sh", ["-c", "sleep 30 & echo $!; wait"], {
      stdio: ["ignore", "pipe", "ignore"],
    });
    const first = await new Promise<string>((resolve) =>
      child.stdout?.once("data", (c) => resolve(String(c))),
    );
    const grandchild = Number(first.trim());
    expect(await killGroup(child.pgid, { graceMs: 2000, clock })).toStrictEqual({
      killed: true,
      escalated: false,
    });
    expect((await child.exited).signal).toBe("SIGTERM");
    expect(await until(() => !exists(grandchild))).toBe(true);
  });

  it("escalates to KILL after the grace when TERM is ignored", async () => {
    const child = start("sh", ["-c", "trap '' TERM; echo ready; sleep 30 & wait"], {
      stdio: ["ignore", "pipe", "ignore"],
    });
    await new Promise((resolve) => child.stdout?.once("data", resolve));
    expect(await killGroup(child.pgid, { graceMs: 100, clock })).toStrictEqual({
      killed: true,
      escalated: true,
    });
    expect((await child.exited).signal).toBe("SIGKILL");
    await readAll(child.stdout);
  });

  it("wakes a stopped group so TERM ends it", async () => {
    const child = start("sleep", ["30"], { stdio: "ignore" });
    process.kill(-child.pgid, "SIGSTOP");
    expect(await killGroup(child.pgid, { graceMs: 2000, clock })).toStrictEqual({
      killed: true,
      escalated: false,
    });
  });
});
