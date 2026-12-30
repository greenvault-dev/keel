// One retained, local PostgreSQL container per compatible test pool. The lock protects transitions,
// never the workload. Holder files belong to the actual workloads, including orphaned children.
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { type Clock, errorCode, type Random, randomToken, sleep } from "@keel-kit/base";
import { ensurePrivateDir } from "@keel-kit/base/paths";
import { acquire } from "@keel-kit/file-lock";
import { createHolders } from "@keel-kit/proc";
import { checkImage, type DockerRunner, parsePort } from "./docker.ts";

export interface PoolSpec {
  pool: string;
  database: string;
  image: string;
}

export interface PoolDeps {
  state: string;
  docker: DockerRunner;
  clock: Clock;
  random: Random;
  isAlive?: (pid: number) => boolean;
}

interface TestPool {
  reserve<T extends { pid: number }>(
    session: string,
    pid: number,
    use: (server: { port: number; url: string }) => T,
  ): Promise<T>;
  release(session: string): Promise<void>;
  held(session: string): Promise<boolean>;
}

const LABEL = "keel.pg.pool";
const ID = /^[0-9a-f]{64}$/;
const FORMAT = `{{.Id}} {{index .Config.Labels "${LABEL}"}} {{.Config.Image}} {{.State.Status}} {{.State.StartedAt}}`;

function read(path: string): string | undefined {
  try {
    return readFileSync(path, "utf8").trim();
  } catch (e) {
    if (errorCode(e) === "ENOENT") return undefined;
    throw e;
  }
}

// Docker contexts are mutable. Resolve the local socket once, then pin every operation to it.
export async function localDocker(
  docker: DockerRunner,
  env: NodeJS.ProcessEnv,
): Promise<DockerRunner & { socket: string }> {
  let socket = env.DOCKER_CONTEXT ? undefined : env.DOCKER_HOST;
  if (!socket) {
    const context = await docker.run([
      "context",
      "inspect",
      "--format",
      "{{.Endpoints.docker.Host}}",
    ]);
    if (context.code !== 0) throw new Error("cannot resolve the local Docker context");
    socket = context.stdout.trim();
  }
  if (!socket.startsWith("unix:///")) throw new Error("a local Docker Unix socket is required");
  const host = socket;
  return { socket: host, run: (args, opts) => docker.run(["--host", host, ...args], opts) };
}

export function testPool(spec: PoolSpec, deps: PoolDeps): TestPool {
  const { pool, image, database } = spec;
  checkImage(image);
  if (!/^[a-z][a-z0-9_-]{0,47}$/.test(pool) || !/^[a-z][a-z0-9_]{0,62}$/.test(database))
    throw new Error("invalid pool or database name");
  const key = createHash("sha256")
    .update(JSON.stringify([1, pool, image, database]))
    .digest("hex");
  const dir = join(deps.state, "pg-run", key);
  if (!ensurePrivateDir(dir).ok) throw new Error("cannot secure the pool state directory");
  const holders = createHolders<"postgres">(dir, deps);
  const started = join(dir, "started");
  const identity = join(dir, "id");
  const secret = join(dir, "password");

  async function locked<T>(action: () => Promise<T>): Promise<T> {
    const lock = await acquire({
      path: join(dir, "transition.lock"),
      liveness: { mode: "pid" },
      order: "arrival",
    });
    if (!lock.ok) throw new Error("cannot lock the test server");
    try {
      return await action();
    } finally {
      lock.value.release();
    }
  }

  async function docker(args: string[], env?: Record<string, string>) {
    const result = await deps.docker.run(args, env ? { env } : {});
    if (result.code !== 0)
      throw new Error(`docker ${args[0]} failed for pool ${pool} (exit ${result.code})`);
    return result.stdout.trim();
  }

  async function inspect(id: string) {
    if (!ID.test(id)) throw new Error("invalid saved container ID");
    const [actual, label, pin, status, since] = (
      await docker(["inspect", "--type", "container", "--format", FORMAT, id])
    ).split(" ");
    if (actual !== id || label !== key || pin !== image || !since)
      throw new Error("cannot verify test server ownership");
    return { status, since };
  }

  async function start() {
    let id = read(identity);
    let password = read(secret);
    if (id === undefined) {
      if (password === undefined) {
        password = randomToken(deps.random);
        writeFileSync(secret, password, { flag: "wx", mode: 0o600 });
      }
      id = await docker(
        [
          "create",
          "--name",
          `keel-pg-${pool}-${key.slice(0, 12)}`,
          "--label",
          `${LABEL}=${key}`,
          "--publish",
          "127.0.0.1::5432",
          "--env",
          "POSTGRES_PASSWORD",
          "--env",
          "POSTGRES_DB",
          image,
          "postgres",
          "-c",
          "max_connections=200",
        ],
        { POSTGRES_PASSWORD: password, POSTGRES_DB: database },
      );
      if (!ID.test(id)) throw new Error("Docker did not return a full container ID");
      writeFileSync(identity, id, { flag: "wx", mode: 0o600 });
    }
    if (!password || !/^[A-Za-z0-9_-]{43}$/.test(password))
      throw new Error("invalid pool credential");
    let state = await inspect(id);
    if (state.status === "created" || state.status === "exited") {
      await docker(["start", id]);
      state = await inspect(id);
      if (state.status === "running") writeFileSync(started, state.since, { mode: 0o600 });
    }
    if (state.status !== "running" || state.since !== read(started))
      throw new Error("test server was started outside this pool");
    const port = parsePort(await docker(["port", id, "5432/tcp"]));
    if (!port || port > 65535) throw new Error("missing local Postgres port");
    // TCP excludes the temporary Unix-only server the entrypoint runs during first initialization.
    for (let i = 0; i < 60; i++) {
      const probe = await deps.docker.run([
        "exec",
        id,
        "pg_isready",
        "-h",
        "127.0.0.1",
        "-U",
        "postgres",
        "-d",
        database,
      ]);
      if (probe.code === 0)
        return { port, url: `postgres://postgres:${password}@127.0.0.1:${port}/${database}` };
      await sleep(500, { clock: deps.clock });
    }
    throw new Error("test server did not become ready");
  }

  async function reserve<T extends { pid: number }>(
    session: string,
    pid: number,
    use: (server: { port: number; url: string }) => T,
  ) {
    return locked(async () => {
      await holders.add("postgres", key, { session, pid });
      const child = use(await start());
      await holders.add("postgres", key, { session, pid: child.pid });
      return child;
    });
  }

  async function held(session: string) {
    return (await holders.others("postgres", key, "observer")).includes(session);
  }

  async function release(session: string) {
    await sleep(2000, { clock: deps.clock });
    await locked(async () => {
      if (await held(session)) return;
      await holders.drop("postgres", key, session);
      if ((await holders.others("postgres", key, session)).length > 0) return;
      const id = read(identity);
      if (id === undefined) return;
      const state = await inspect(id);
      if (state.status === "running" && state.since === read(started)) await docker(["stop", id]);
    });
  }

  return { reserve, release, held };
}
