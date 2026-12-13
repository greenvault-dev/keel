import { seededRandom } from "@keel-kit/base/testing/random";
import { describe, expect, it } from "vitest";
import { parsePort, reapContainers, startContainer } from "../src/docker.ts";
import { fakeDockerRunner } from "../src/testing/docker-runner.ts";
import { argsOf, CONTAINER_ID, IMAGE, workingDocker } from "./fake-docker.ts";

const random = seededRandom(7);
const start = (docker: ReturnType<typeof workingDocker>, settings: Record<string, string> = {}) =>
  startContainer(docker, { image: IMAGE, label: "keel-pg-test", now: 1_000_000, random, settings });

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
    const docker = workingDocker({ port: { stdout: "0.0.0.0:49153\n" } });
    await expect(start(docker)).rejects.toThrow(/no loopback port/);
    expect(docker.calls.at(-1)?.args).toEqual(["rm", "-f", "-v", CONTAINER_ID]);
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

describe("reapContainers", () => {
  it("removes only labelled containers started longer ago than staleAfterMs", async () => {
    const docker = workingDocker({
      ps: { stdout: "aaa 1000\nbbb 9000\nccc\nddd not-a-time\n" },
    });
    const removed = await reapContainers(docker, {
      label: "keel-pg-test",
      now: 10_000,
      staleAfterMs: 5000,
    });
    expect(removed).toEqual(["aaa"]);
    expect(docker.calls[0]?.args).toEqual([
      "ps",
      "-a",
      "--filter",
      "label=keel-pg-test",
      "--format",
      '{{.ID}} {{.Label "keel-pg-test.started"}}',
    ]);
    expect(docker.calls.slice(1).map((c) => c.args)).toEqual([["rm", "-f", "-v", "aaa"]]);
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
