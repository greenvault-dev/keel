import { EventEmitter } from "node:events";
import { seededRandom } from "@keel-kit/base/testing/random";
import { describe, expect, it } from "vitest";
import {
  type ContainerOwner,
  checkLabel,
  ownerValue,
  parsePort,
  reapContainers,
  startContainer,
} from "../src/docker.ts";
import { fakeDockerRunner } from "../src/testing/docker-runner.ts";
import { argsOf, CONTAINER_ID, IMAGE, workingDocker } from "./fake-docker.ts";

const random = seededRandom(7);
const OWNER = { host: "build-host", pid: 4242 };
const start = (
  docker: ReturnType<typeof workingDocker>,
  settings: Record<string, string> = {},
  over: Partial<Parameters<typeof startContainer>[1]> = {},
) =>
  startContainer(docker, {
    image: IMAGE,
    label: "keel-pg-test",
    now: 1_000_000,
    random,
    settings,
    owner: OWNER,
    exit: new EventEmitter(),
    ...over,
  });

describe("startContainer", () => {
  it("runs the pinned image on a Docker-picked loopback port, labelled, with tmpfs over each volume", async () => {
    const docker = workingDocker();
    const started = await start(docker, { fsync: "off", max_connections: "120" });
    const run = argsOf(docker, "run");
    expect(run.slice(0, 6)).toEqual([
      "run",
      "-d",
      "--label",
      "keel-pg-test",
      "--label",
      "keel-pg-test.started=1000000",
    ]);
    expect(run.slice(6, 8)).toEqual(["--label", `keel-pg-test.owner=${ownerValue(OWNER)}`]);
    expect(ownerValue(OWNER)).toMatch(/^[0-9a-f]{16}:4242$/);
    expect(run.join(" ")).not.toContain("build-host");
    expect(run).not.toContain("--rm");
    expect(run).toContain("127.0.0.1::5432");
    expect(run.join(" ")).toContain("--tmpfs /var/lib/postgresql/data");
    expect(run.slice(-5)).toEqual([IMAGE, "-c", "fsync=off", "-c", "max_connections=120"]);
    expect(started.id).toBe(CONTAINER_ID);
    expect(started.settings).toEqual({ fsync: "off", max_connections: "120" });
    expect(started.adminUrl).toMatch(
      /^postgres:\/\/postgres:[A-Za-z0-9_-]+@127\.0\.0\.1:49153\/postgres$/,
    );
  });

  it("takes a key=value label and extra labels, keyed by the label's key", async () => {
    const docker = workingDocker();
    await start(docker, {}, { label: "ci-pg=myapp", labels: { "ci-job": "build-7" } });
    const labels = argsOf(docker, "run").flatMap((a, i, all) =>
      all[i - 1] === "--label" ? [a] : [],
    );
    expect(labels).toEqual([
      "ci-pg=myapp",
      "ci-pg.started=1000000",
      `ci-pg.owner=${ownerValue(OWNER)}`,
      "ci-job=build-7",
    ]);
  });

  it.each([
    ["an upper-case key", "Keel"],
    ["an empty value", "keel="],
    ["a value with a space", "keel=a b"],
    ["a second =", "keel=a=b"],
  ])("refuses a label with %s", (_, label) => {
    expect(() => checkLabel(label)).toThrow(/label/);
  });

  it.each([
    ["a bad key", { "Bad Key": "x" }],
    ["a key the harness writes", { "keel-pg-test.owner": "x" }],
  ])("refuses an extra label with %s", async (_, labels) => {
    await expect(start(workingDocker(), {}, { labels })).rejects.toThrow(/extra container label/);
  });

  it("removes the container when the process exits before stop(), and only until stop()", async () => {
    const exit = new EventEmitter();
    const docker = workingDocker();
    const started = await start(docker, {}, { exit });
    expect(exit.listenerCount("exit")).toBe(1);
    exit.emit("exit", 130);
    // Started at once, inside the exit event: nothing after it is awaited.
    expect(docker.calls.at(-1)?.args).toEqual(["rm", "-f", "-v", CONTAINER_ID]);

    const again = new EventEmitter();
    const second = workingDocker();
    const kept = await start(second, {}, { exit: again });
    await kept.stop();
    expect(again.listenerCount("exit")).toBe(0);
    again.emit("exit", 0);
    expect(second.calls.filter((c) => c.args[0] === "rm")).toHaveLength(1);
    expect(started.id).toBe(CONTAINER_ID);
  });

  it("hands the password to docker through its environment, never as an argument", async () => {
    const docker = workingDocker();
    const started = await start(docker);
    const call = docker.calls.find((c) => c.args[0] === "run");
    const password = call?.env["POSTGRES_PASSWORD"] ?? "";
    expect(password).toMatch(/^[A-Za-z0-9_-]{18,}$/);
    expect(call?.args).toContain("POSTGRES_PASSWORD");
    expect(call?.args.join(" ")).not.toContain(password);
    expect(new URL(started.adminUrl).password).toBe(password);
    for (const other of docker.calls.filter((c) => c.args[0] !== "run")) {
      expect(other.env).toEqual({});
    }
  });

  it("pulls the image when it is not present, then inspects it again", async () => {
    let inspected = 0;
    const docker = workingDocker({
      image: () => (++inspected === 1 ? { code: 1, stderr: "No such image" } : { stdout: "null" }),
      pull: {},
    });
    await start(docker);
    expect(docker.calls.map((c) => c.args[0])).toEqual(["image", "pull", "image", "run", "port"]);
    expect(docker.calls[1]?.args).toEqual(["pull", "--quiet", IMAGE]);
  });

  it("fails with a next step when docker cannot be started", async () => {
    const docker = fakeDockerRunner({ image: { code: 127, stderr: "spawn docker ENOENT" } });
    await expect(start(docker)).rejects.toThrow(/cannot be started.*local server's URL/s);
  });

  it("removes the container when no port is published", async () => {
    const exit = new EventEmitter();
    const docker = workingDocker({ port: { stdout: "0.0.0.0:49153\n" } });
    await expect(start(docker, {}, { exit })).rejects.toThrow(/no loopback port/);
    expect(docker.calls.at(-1)?.args).toEqual(["rm", "-f", "-v", CONTAINER_ID]);
    expect(exit.listenerCount("exit")).toBe(0);
  });

  it.each([
    ["a tag alone", "postgres:17"],
    ["a short digest", "postgres:17@sha256:abc"],
  ])("refuses an image with %s", async (_, image) => {
    await expect(
      startContainer(workingDocker(), {
        image,
        label: "keel-pg-test",
        now: 0,
        random,
        settings: {},
        owner: OWNER,
      }),
    ).rejects.toThrow(/sha256/);
  });

  it("refuses a setting name that is not a parameter name", async () => {
    await expect(start(workingDocker(), { "fsync=off -c x": "1" })).rejects.toThrow(/setting name/);
  });
});

describe("a started container's exit report", () => {
  it.each<
    [
      string,
      Record<string, { code?: number; stdout?: string; stderr?: string }>,
      RegExp | undefined,
    ]
  >([
    ["running", {}, undefined],
    [
      "exited, with its log",
      {
        inspect: { stdout: "false\n" },
        logs: { stderr: 'FATAL:  invalid value for parameter "shared_buffers": "notasize"\n' },
      },
      /exited: FATAL: {2}invalid value for parameter "shared_buffers"/,
    ],
    ["gone", { inspect: { code: 1, stderr: "No such object: x\n" } }, /gone: No such object/],
  ])("is %s", async (_, replies, report) => {
    const started = await start(workingDocker(replies));
    const exited = await started.exited();
    if (report === undefined) expect(exited).toBeUndefined();
    else expect(exited).toMatch(report);
  });
});

/** An owner label of a process on the reaping host. */
const here = (pid: number): string => ownerValue({ host: OWNER.host, pid });

/** The reaping process: pid 4242 on build-host, with `alive` the other pids still running. */
function reaper(alive: readonly number[] = []): ContainerOwner {
  return { ...OWNER, isAlive: (pid) => pid === OWNER.pid || alive.includes(pid) };
}

describe("reapContainers", () => {
  it("removes only labelled containers started longer ago than staleAfterMs", async () => {
    const docker = workingDocker({
      ps: { stdout: "aaa 1000\nbbb 9000\nccc\nddd not-a-time\n" },
    });
    const removed = await reapContainers(docker, {
      label: "keel-pg-test",
      now: 10_000,
      staleAfterMs: 5000,
      owner: reaper(),
    });
    expect(removed).toEqual(["aaa"]);
    expect(docker.calls[0]?.args).toEqual([
      "ps",
      "-a",
      "--filter",
      "label=keel-pg-test",
      "--format",
      '{{.ID}} {{.Label "keel-pg-test.started"}} {{.Label "keel-pg-test.owner"}}',
    ]);
    expect(docker.calls.slice(1).map((c) => c.args)).toEqual([["rm", "-f", "-v", "aaa"]]);
  });

  it("removes a fresh container whose starting process on this host is gone, at any age", async () => {
    const elsewhere = ownerValue({ host: "other-host", pid: 11 });
    const docker = workingDocker({
      ps: {
        stdout: [
          `gone 9000 ${here(11)}`,
          `alive 9000 ${here(12)}`,
          `mine 9000 ${here(4242)}`,
          `other 9000 ${elsewhere}`,
          "unowned 9000",
          `garbled 9000 ${here(11)}x`,
        ].join("\n"),
      },
    });
    const removed = await reapContainers(docker, {
      label: "ci-pg=myapp",
      now: 10_000,
      staleAfterMs: 60 * 60 * 1000,
      owner: reaper([12]),
    });
    expect(removed).toEqual(["gone"]);
    expect(docker.calls[0]?.args.slice(2, 4)).toEqual(["--filter", "label=ci-pg=myapp"]);
    expect(docker.calls[0]?.args[5]).toBe(
      '{{.ID}} {{.Label "ci-pg.started"}} {{.Label "ci-pg.owner"}}',
    );
  });
});

describe("parsePort", () => {
  it.each([
    ["127.0.0.1:5000\n[::1]:5000\n", 5000],
    ["[::]:5000\n127.0.0.1:6000", 6000],
    ["0.0.0.0:5000", undefined],
    ["", undefined],
  ])("reads %j", (stdout, port) => {
    expect(parsePort(stdout)).toBe(port);
  });
});
