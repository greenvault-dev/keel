import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fakeClock } from "@keel-kit/base/testing/clock";
import { seededRandom } from "@keel-kit/base/testing/random";
import { afterEach, expect, it } from "vitest";
import { localDocker, testPool } from "../src/pool.ts";
import { IMAGE, workingDocker } from "./fake-docker.ts";

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function fixture() {
  const state = mkdtempSync(join(tmpdir(), "pg-pool-"));
  dirs.push(state);
  const clock = fakeClock();
  const id = "a".repeat(64);
  let stamp = "created never";
  let label = "";
  const docker = workingDocker({
    create: ({ args }) => {
      label = args[args.indexOf("--label") + 1]?.split("=")[1] ?? "";
      return { stdout: id };
    },
    inspect: () => ({ stdout: [id, label, IMAGE, stamp].join(" ") }),
    start: () => {
      stamp = "running first";
      return {};
    },
    exec: {},
    stop: {},
  });
  const alive = new Set([11, 12]);
  const deps = {
    docker,
    clock,
    random: seededRandom(11),
    state,
    isAlive: (pid: number) => alive.has(pid),
  };
  const make = () => testPool({ pool: "unit", database: "scratch", image: IMAGE }, deps);
  const server = make();
  return {
    docker,
    alive,
    server,
    make,
    restart: () => {
      stamp = "running external";
    },
    release: async (session: string) => {
      const finished = server.release(session);
      await clock.advance(2000);
      await finished;
    },
  };
}

it("shares one pinned server and stops only the verified ID after the last workload exits", async () => {
  const { docker, alive, server, make, release } = fixture();
  const first = await server.reserve("one", process.pid, ({ port }) => ({ pid: 11, port }));
  expect(first.port).toBe(49153);
  await make().reserve("two", process.pid, () => ({ pid: 12 }));
  alive.delete(11);
  await release("one");
  expect(docker.calls.filter((c) => c.args[0] === "start")).toHaveLength(1);
  expect(docker.calls.some((c) => c.args[0] === "stop")).toBe(false);
  alive.delete(12);
  await release("two");
  expect(docker.calls.at(-1)?.args).toEqual(["stop", "a".repeat(64)]);
  expect(docker.calls.some((c) => c.args.includes("rm"))).toBe(false);
});

it("leaves an externally restarted container alone and rejects a remote engine", async () => {
  const { docker, server, restart, release } = fixture();
  await server.reserve("one", process.pid, () => ({ pid: 13 }));
  restart();
  await release("one");
  expect(docker.calls.some((c) => c.args[0] === "stop")).toBe(false);
  await expect(localDocker(docker, { DOCKER_HOST: "ssh://example.invalid" })).rejects.toThrow(
    "local Docker",
  );
});
