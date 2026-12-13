// createGlobalSetup without a server: option checks, the host guard, and failures that must fail setup.
import { createServer } from "node:net";
import { fakeClock } from "@keel-kit/base/testing/clock";
import { seededRandom } from "@keel-kit/base/testing/random";
import { describe, expect, it } from "vitest";
import type { TestProject } from "vitest/node";
import { createGlobalSetup, type HarnessOptions } from "../src/index.ts";
import { runTeardown } from "../src/setup.ts";
import { fakeDockerRunner } from "../src/testing/docker-runner.ts";
import { argsOf, CONTAINER_ID, IMAGE, workingDocker } from "./fake-docker.ts";

const FIXTURES = new URL("./fixtures/migrations/", import.meta.url);

function options(over: Partial<HarnessOptions> = {}): HarnessOptions & { migrated: string[] } {
  const migrated: string[] = [];
  return {
    prefix: "unit_pgtest",
    provision: { container: { image: IMAGE, label: "keel-pg-test", docker: workingDocker() } },
    allowRemote: false,
    migrate: (url) => {
      migrated.push(url);
      return Promise.resolve();
    },
    fingerprint: [FIXTURES],
    staleAfterMs: 60_000,
    random: seededRandom(5),
    ...over,
    migrated,
  };
}

function fakeProject(): Pick<TestProject, "provide"> & { provided: Map<string, unknown> } {
  const provided = new Map<string, unknown>();
  return {
    provided,
    provide: (key, value) => {
      provided.set(key, value);
    },
  };
}

/** A loopback port nothing listens on. */
async function closedPort(): Promise<number> {
  const server = createServer();
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const address = server.address();
  await new Promise<void>((r) => server.close(() => r()));
  return typeof address === "object" && address !== null ? address.port : 0;
}

/** Drives a fake clock until the promise settles, letting socket events in between steps. */
async function settle<T>(p: Promise<T>, clock: ReturnType<typeof fakeClock>): Promise<T> {
  const state = { done: false };
  const watched = p.finally(() => {
    state.done = true;
  });
  watched.catch(() => {});
  while (!state.done) {
    await clock.advance(1000);
    await new Promise((r) => setImmediate(r));
  }
  return watched;
}

describe("createGlobalSetup options", () => {
  it.each<[string, Partial<HarnessOptions>, RegExp]>([
    ["a bad prefix", { prefix: "Bad" }, /harness prefix/],
    ["no provision", { provision: {} }, /url or a container/],
    [
      "an image without a digest",
      { provision: { container: { image: "postgres:17", label: "keel-pg-test" } } },
      /sha256/,
    ],
    ["a bad label", { provision: { container: { image: IMAGE, label: "Keel Label" } } }, /label/],
    [
      "an extra label the harness writes",
      {
        provision: {
          container: { image: IMAGE, label: "ci-pg=app", labels: { "ci-pg.started": "1" } },
        },
      },
      /extra container label/,
    ],
    ["staleAfterMs 0", { staleAfterMs: 0 }, /staleAfterMs/],
    ["no fingerprint input", { fingerprint: [] }, /fingerprint/],
    ["a bad setting name", { serverSettings: { "a b": "1" } }, /setting name/],
    ["a bad budget", { maxConnectionsBudget: { workers: 0, poolMax: 2 } }, /workers/],
  ])("refuses %s when the setup is created", (_, over, message) => {
    expect(() => createGlobalSetup(options(over))).toThrow(message);
  });
});

describe("createGlobalSetup failures", () => {
  it("refuses a remote URL before connecting or migrating", async () => {
    const o = options({ provision: { url: "postgres://u:secret@db.example.com:5432/postgres" } });
    const project = fakeProject();
    await expect(createGlobalSetup(o)(project)).rejects.toThrow(/refusing .* db\.example\.com/);
    expect(o.migrated).toEqual([]);
    expect(project.provided.size).toBe(0);
  });

  it("fails setup, never skips, when the given server does not answer", async () => {
    const clock = fakeClock({ now: 1_000_000 });
    const port = await closedPort();
    const o = options({
      provision: { url: `postgres://u:secret@127.0.0.1:${port}/postgres` },
      clock,
    });
    const project = fakeProject();
    const run = createGlobalSetup(o)(project);
    await expect(settle(run, clock)).rejects.toThrow(
      /no Postgres answered at postgres:\/\/127\.0\.0\.1.*never skipped/,
    );
    expect(project.provided.size).toBe(0);
  });

  it("names the server in a failure without any credential, a password in the query included", async () => {
    const clock = fakeClock({ now: 1_000_000 });
    const port = await closedPort();
    const o = options({
      provision: { url: `postgres://u:canary-a1@127.0.0.1:${port}/postgres?password=canary-b2` },
      clock,
    });
    const failure = await settle(createGlobalSetup(o)(fakeProject()), clock).catch(
      (e: unknown) => e,
    );
    expect(String(failure)).toMatch(/no Postgres answered/);
    expect(String(failure)).not.toMatch(/canary/);
  });

  it("fails setup when docker cannot be started", async () => {
    const docker = fakeDockerRunner({ ps: { code: 127, stderr: "spawn docker ENOENT" } });
    const o = options({
      provision: { container: { image: IMAGE, label: "keel-pg-test", docker } },
    });
    await expect(createGlobalSetup(o)(fakeProject())).rejects.toThrow(/cannot be started/);
  });

  it("removes the container it started when the server never answers", async () => {
    const clock = fakeClock({ now: 1_000_000 });
    const port = await closedPort();
    const docker = workingDocker({ port: { stdout: `127.0.0.1:${port}\n` } });
    const o = options({
      provision: { container: { image: IMAGE, label: "keel-pg-test", docker } },
      clock,
      maxConnectionsBudget: { workers: 40, poolMax: 4 },
    });
    await expect(settle(createGlobalSetup(o)(fakeProject()), clock)).rejects.toThrow(
      /\(container\): no Postgres answered/,
    );
    const run = argsOf(docker, "run");
    expect(run).toContain("max_connections=178");
    expect(run).toContain("fsync=off");
    expect(docker.calls.at(-1)?.args).toEqual(["rm", "-f", "-v", CONTAINER_ID]);
  });

  it("removes the container as the process exits while setup still runs, and stops listening after", async () => {
    const clock = fakeClock({ now: 1_000_000 });
    const port = await closedPort();
    const docker = workingDocker({ port: { stdout: `127.0.0.1:${port}\n` } });
    const o = options({
      provision: { container: { image: IMAGE, label: "keel-pg-test", docker } },
      clock,
    });
    const before = process.listeners("exit");
    const run = createGlobalSetup(o)(fakeProject());
    run.catch(() => {});
    while (!docker.calls.some((c) => c.args[0] === "port")) {
      await new Promise((r) => setImmediate(r));
    }
    const added = process.listeners("exit").filter((l) => !before.includes(l));
    expect(added).toHaveLength(1);
    // What SIGINT or SIGTERM leads to: Vitest calls process.exit() and skips the teardown.
    added[0]?.(130);
    expect(docker.calls.at(-1)?.args).toEqual(["rm", "-f", "-v", CONTAINER_ID]);
    await expect(settle(run, clock)).rejects.toThrow(/no Postgres answered/);
    expect(process.listeners("exit")).toEqual(before);
  });

  it("gives serverSettings the last word over the container's own settings", async () => {
    const clock = fakeClock({ now: 1_000_000 });
    const port = await closedPort();
    const docker = workingDocker({
      port: { stdout: `127.0.0.1:${port}\n` },
      inspect: { stdout: "false\n" },
    });
    const o = options({
      provision: { container: { image: IMAGE, label: "keel-pg-test", docker } },
      clock,
      serverSettings: { fsync: "on", work_mem: "8MB" },
    });
    await expect(settle(createGlobalSetup(o)(fakeProject()), clock)).rejects.toThrow();
    const run = argsOf(docker, "run");
    expect(run).toContain("fsync=on");
    expect(run).not.toContain("fsync=off");
    expect(run).toContain("work_mem=8MB");
  });

  it("fails at once with the container's log when Postgres refuses to start, and removes it", async () => {
    const clock = fakeClock({ now: 1_000_000 });
    const port = await closedPort();
    const docker = workingDocker({
      port: { stdout: `127.0.0.1:${port}\n` },
      inspect: { stdout: "false\n" },
      logs: { stderr: 'FATAL:  invalid value for parameter "shared_buffers": "notasize"\n' },
    });
    const o = options({
      provision: { container: { image: IMAGE, label: "keel-pg-test", docker } },
      clock,
      serverSettings: { shared_buffers: "notasize" },
    });
    await expect(settle(createGlobalSetup(o)(fakeProject()), clock)).rejects.toThrow(
      /did not start in the container .*invalid value for parameter "shared_buffers"/,
    );
    // One round of connects, then the look at the container: not the whole wait.
    expect(docker.calls.filter((c) => c.args[0] === "inspect")).toHaveLength(1);
    expect(docker.calls.at(-1)?.args).toEqual(["rm", "-f", "-v", CONTAINER_ID]);
  });
});

describe("runTeardown", () => {
  it("runs every step in order, a failing one included, and rethrows the first failure", async () => {
    const ran: string[] = [];
    const step =
      (name: string, fail = false) =>
      () => {
        ran.push(name);
        return fail ? Promise.reject(new Error(`${name} failed`)) : Promise.resolve();
      };
    await expect(
      runTeardown([step("drop clones", true), step("release", true), step("stop")]),
    ).rejects.toThrow("drop clones failed");
    expect(ran).toEqual(["drop clones", "release", "stop"]);
  });
});
