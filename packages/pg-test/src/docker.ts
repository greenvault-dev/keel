// The throwaway Postgres container: started from a digest-pinned image on a loopback port Docker picks,
// labelled so a later run can remove what an interrupted one left, with its data on tmpfs so no volume
// outlives it. DockerRunner is the seam; its contract and fake are in ./testing.
import { createHash } from "node:crypto";
import { type Clock, type Random, randomToken, systemClock } from "@keel-kit/base";
import { systemProbe } from "@keel-kit/file-lock";
import { boundedExec, EXEC_EXIT, type Exec } from "@keel-kit/proc";
import { InvariantError } from "@keel-kit/result";

/** Options of one docker call. */
export interface DockerRunOptions {
  /** Laid over the runner's own environment for this call only, never through the argument list. */
  env?: Readonly<Record<string, string>>;
}

/**
 * Runs the docker CLI with `args`, each one argument (never through a shell), and reports its exit code,
 * stdout and stderr unchanged. Code 127 means docker could not be started. `run` starts the command before
 * it returns, and the command does not end with this process: the harness removes its container from the
 * process's `exit` event, where nothing awaited runs any more.
 */
export interface DockerRunner {
  run(
    args: readonly string[],
    o?: DockerRunOptions,
  ): Promise<{ code: number; stdout: string; stderr: string }>;
}

/** How long one docker command may run by default. A pull of the image is the slow one. An estimate. */
export const DOCKER_TIMEOUT_MS = 300_000;

/** The default DockerRunner: `docker` through proc's bounded exec, with this process's environment. */
export function dockerRunner(
  o: { exec?: Exec; clock?: Clock; timeoutMs?: number } = {},
): DockerRunner {
  const exec =
    o.exec ??
    boundedExec({
      clock: o.clock ?? systemClock(),
      env: Object.fromEntries(
        Object.entries(process.env).filter((e): e is [string, string] => e[1] !== undefined),
      ),
    });
  const timeoutMs = o.timeoutMs ?? DOCKER_TIMEOUT_MS;
  return {
    run: (args, call) =>
      exec("docker", args, {
        timeoutMs,
        ...(call?.env === undefined ? {} : { env: { ...call.env } }),
      }),
  };
}

/** The postgres:<tag>@sha256:<64 hex> form the harness accepts: a tag alone floats. */
const PINNED_IMAGE = /^[a-z0-9][a-z0-9._/-]*(?::[A-Za-z0-9._-]+)?@sha256:[0-9a-f]{64}$/;
/** A Docker label key, such as `keel-pg-test`. */
const LABEL_KEY = /^[a-z0-9](?:[a-z0-9.-]{0,62}[a-z0-9])?$/;
/** A Docker label value the harness accepts: no spaces, quotes or `=`. */
const LABEL_VALUE = /^[A-Za-z0-9._:/@+-]{1,128}$/;
/** A server setting name; values go to Postgres as one argument each, never through a shell. */
const SETTING_NAME = /^[a-z_][a-z0-9_]*(?:\.[a-z_][a-z0-9_]*)?$/;

export function checkImage(image: string): void {
  if (!PINNED_IMAGE.test(image)) {
    throw new InvariantError(
      "the container image is name[:tag]@sha256:<64 hex>: a tag alone floats",
    );
  }
}

/** The key of a harness label given as `key` or `key=value`. */
export function labelKey(label: string): string {
  const at = label.indexOf("=");
  return at === -1 ? label : label.slice(0, at);
}

/**
 * Checks the harness label: a lower-case Docker label key (`keel-pg-test`), or a key and a value
 * (`ci-pg=myapp`). The reaper removes stale containers carrying exactly this label, so it names one project.
 */
export function checkLabel(label: string): void {
  const key = labelKey(label);
  const value = key === label ? undefined : label.slice(key.length + 1);
  if (!LABEL_KEY.test(key) || (value !== undefined && !LABEL_VALUE.test(value))) {
    throw new InvariantError(
      "the container label is a lower-case Docker label key, such as keel-pg-test, or key=value, " +
        "such as ci-pg=myapp, with a value of letters, digits and ._:/@+-",
    );
  }
}

/**
 * Checks extra labels for the container: each a Docker label key with a value, none of them a key the
 * harness writes itself.
 */
export function checkExtraLabels(label: string, labels: Readonly<Record<string, string>>): void {
  const key = labelKey(label);
  const own = new Set([key, startedLabel(key), ownerLabel(key)]);
  for (const [name, value] of Object.entries(labels)) {
    if (!LABEL_KEY.test(name) || !LABEL_VALUE.test(value)) {
      throw new InvariantError(
        "an extra container label is a lower-case Docker label key with a value of letters, digits and ._:/@+-",
      );
    }
    if (own.has(name)) {
      throw new InvariantError(
        `the extra container label ${name} is one the harness writes itself`,
      );
    }
  }
}

export function checkSettingName(name: string): void {
  if (!SETTING_NAME.test(name)) {
    throw new InvariantError("a server setting name is a lower-case Postgres parameter name");
  }
}

/** Server settings for a throwaway cluster: durability is not under test. Not synchronous_commit, see the README. */
export const CONTAINER_SETTINGS: Readonly<Record<string, string>> = {
  fsync: "off",
  full_page_writes: "off",
};

/** How many lines of a container's log an exit report carries. */
const LOG_TAIL_LINES = 20;

/** The label that carries a container's start time (ms since the epoch), for the reaper. */
export const startedLabel = (key: string): string => `${key}.started`;
/** The label that names the process that started a container (`<host digest>:<pid>`), for the reaper. */
export const ownerLabel = (key: string): string => `${key}.owner`;

/** The process that starts containers, and how to tell whether another process still runs. */
export interface ContainerOwner {
  host: string;
  pid: number;
  /** True while a process with this pid exists on this host. */
  isAlive(pid: number): boolean;
}

/** This process, from file-lock's systemProbe: os.hostname, process.pid and `kill(pid, 0)` (EPERM counts as alive). */
export function systemOwner(): ContainerOwner {
  const { host, pid, isAlive } = systemProbe();
  return { host, pid, isAlive };
}

/** The host as an owner label carries it: a digest, so the label does not spell the machine's name. */
function hostDigest(host: string): string {
  return createHash("sha256").update(host, "utf8").digest("hex").slice(0, 16);
}

/** The owner label's value for `owner`. */
export function ownerValue(owner: Pick<ContainerOwner, "host" | "pid">): string {
  return `${hostDigest(owner.host)}:${owner.pid}`;
}

/** Where the harness hears that this process exits: `process` by default. */
export interface ExitEvents {
  once(event: "exit", listener: () => void): unknown;
  off(event: "exit", listener: () => void): unknown;
}

/** The last non-empty lines of `text`, joined with " | ". */
function lastLines(text: string): string {
  return text
    .split("\n")
    .map((l) => l.trim())
    .filter((l) => l !== "")
    .slice(-LOG_TAIL_LINES)
    .join(" | ");
}

async function docker(
  runner: DockerRunner,
  args: readonly string[],
  what: string,
  env?: Readonly<Record<string, string>>,
): Promise<string> {
  const out = await runner.run(args, env === undefined ? undefined : { env });
  if (out.code === EXEC_EXIT.cannotStart) {
    throw new Error(
      "the database tests need Postgres: no URL was given and the docker command cannot be started. " +
        "Start Docker, or pass a local server's URL.",
    );
  }
  if (out.code !== 0) {
    const reason = out.stderr.trim().split("\n").slice(-3).join(" ");
    throw new Error(`docker ${what} failed with code ${out.code}: ${reason}`);
  }
  return out.stdout;
}

/**
 * Removes containers carrying `label` that a run started more than `staleAfterMs` ago, and, at any age,
 * those whose owner label names a process on this host that no longer runs (a run that was killed or
 * interrupted before its teardown). A container without a readable start time is left alone. Returns the
 * ids removed.
 */
export async function reapContainers(
  runner: DockerRunner,
  o: { label: string; now: number; staleAfterMs: number; owner: ContainerOwner },
): Promise<string[]> {
  const key = labelKey(o.label);
  const listed = await docker(
    runner,
    [
      "ps",
      "-a",
      "--filter",
      `label=${o.label}`,
      "--format",
      `{{.ID}} {{.Label "${startedLabel(key)}"}} {{.Label "${ownerLabel(key)}"}}`,
    ],
    "ps",
  );
  const here = hostDigest(o.owner.host);
  const ownerGone = (value: string | undefined): boolean => {
    const m = /^([0-9a-f]{16}):(\d{1,10})$/.exec(value ?? "");
    if (m?.[1] !== here || m[2] === undefined) return false;
    const pid = Number(m[2]);
    return pid !== o.owner.pid && !o.owner.isAlive(pid);
  };
  const removed: string[] = [];
  for (const line of listed.split("\n")) {
    const [id, started, owner] = line.trim().split(/\s+/);
    if (id === undefined || id === "" || started === undefined || !/^\d{1,16}$/.test(started))
      continue;
    if (o.now - Number(started) <= o.staleAfterMs && !ownerGone(owner)) continue;
    // -v: removes the container's anonymous volumes with it.
    const out = await runner.run(["rm", "-f", "-v", id]);
    if (out.code === 0) removed.push(id);
  }
  return removed;
}

/** The volumes the image declares, as tmpfs targets, so the container creates no volume at all. */
async function imageVolumes(runner: DockerRunner, image: string): Promise<string[]> {
  const args = ["image", "inspect", "--format", "{{json .Config.Volumes}}", image];
  let out = await runner.run(args);
  if (out.code === EXEC_EXIT.cannotStart) await docker(runner, args, "image inspect");
  if (out.code !== 0) {
    await docker(runner, ["pull", "--quiet", image], "pull");
    out = await runner.run(args);
    if (out.code !== 0) await docker(runner, args, "image inspect");
  }
  const parsed: unknown = JSON.parse(out.stdout.trim() || "null");
  if (parsed === null) return [];
  if (typeof parsed !== "object") throw new Error("docker image inspect printed no volume map");
  return Object.keys(parsed).toSorted();
}

export interface StartedContainer {
  id: string;
  /** postgres://postgres:<password>@127.0.0.1:<port>/postgres */
  adminUrl: string;
  /** The settings the server was started with, for reading back. */
  settings: Readonly<Record<string, string>>;
  /** Undefined while the container runs; otherwise why not, with the last lines of its log. */
  exited(): Promise<string | undefined>;
  /** Removes the container and its anonymous volumes, and stops listening for the process's exit. */
  stop(): Promise<void>;
}

/** Reads the loopback port Docker published for 5432/tcp. */
export function parsePort(stdout: string): number | undefined {
  for (const line of stdout.split("\n")) {
    const m = /^127\.0\.0\.1:(\d{1,5})$/.exec(line.trim());
    if (m?.[1] !== undefined) return Number(m[1]);
  }
  return undefined;
}

/**
 * Starts the container: `docker run -d` with the label, its start time, its owner and any extra labels, a
 * random password, port 5432
 * published on 127.0.0.1 at a port Docker picks, tmpfs over every volume the image declares, and each
 * setting as `-c name=value`. The password reaches docker through its environment (`-e POSTGRES_PASSWORD`
 * without a value), so it never appears in the process list; `docker inspect` still shows it while the
 * container lives. Without `--rm`, so a server that refuses to start leaves its log to read; stop() removes
 * it. Until stop(), the process's exit removes it too (a run interrupted by SIGINT or SIGTERM exits through
 * it); a process killed outright leaves it to the next run's reaper, which reads the owner label. Returns
 * once Docker reports the port; the caller waits for the server.
 */
export async function startContainer(
  runner: DockerRunner,
  o: {
    image: string;
    label: string;
    labels?: Readonly<Record<string, string>>;
    now: number;
    random: Random;
    settings: Readonly<Record<string, string>>;
    owner: Pick<ContainerOwner, "host" | "pid">;
    /** Default: `process`. */
    exit?: ExitEvents;
  },
): Promise<StartedContainer> {
  checkImage(o.image);
  checkLabel(o.label);
  const extra = o.labels ?? {};
  checkExtraLabels(o.label, extra);
  const key = labelKey(o.label);
  const volumes = await imageVolumes(runner, o.image);
  const password = randomToken(o.random, 18);
  const settings = Object.entries(o.settings).flatMap(([name, value]) => {
    checkSettingName(name);
    return ["-c", `${name}=${value}`];
  });
  const stdout = await docker(
    runner,
    [
      "run",
      "-d",
      "--label",
      o.label,
      "--label",
      `${startedLabel(key)}=${Math.floor(o.now)}`,
      "--label",
      `${ownerLabel(key)}=${ownerValue(o.owner)}`,
      ...Object.entries(extra).flatMap(([name, value]) => ["--label", `${name}=${value}`]),
      "-e",
      "POSTGRES_PASSWORD",
      "-p",
      "127.0.0.1::5432",
      ...volumes.flatMap((v) => ["--tmpfs", v]),
      o.image,
      ...settings,
    ],
    "run",
    { POSTGRES_PASSWORD: password },
  );
  const id = stdout.trim().split("\n").at(-1)?.trim() ?? "";
  if (!/^[0-9a-f]{12,64}$/.test(id)) throw new Error("docker run printed no container id");
  const rm = ["rm", "-f", "-v", id];
  const exit = o.exit ?? process;
  // Called while the process exits: the runner starts docker at once, and nothing here is awaited.
  const onExit = (): void => {
    try {
      runner.run(rm).catch(() => {});
    } catch {
      // The process is exiting; the next run's reaper removes what this could not.
    }
  };
  exit.once("exit", onExit);
  const stop = async (): Promise<void> => {
    exit.off("exit", onExit);
    await runner.run(rm);
  };
  const exited = async (): Promise<string | undefined> => {
    const state = await runner.run(["inspect", "--format", "{{.State.Running}}", id]);
    if (state.code === 0 && state.stdout.trim() === "true") return undefined;
    if (state.code !== 0) return `the container is gone: ${lastLines(state.stderr)}`;
    const logs = await runner.run(["logs", "--tail", String(LOG_TAIL_LINES), id]);
    return `the container exited: ${lastLines(`${logs.stdout}\n${logs.stderr}`) || "it wrote no log"}`;
  };
  try {
    const port = parsePort(await docker(runner, ["port", id, "5432/tcp"], "port"));
    if (port === undefined) throw new Error("docker port reported no loopback port for 5432/tcp");
    return {
      id,
      adminUrl: `postgres://postgres:${encodeURIComponent(password)}@127.0.0.1:${port}/postgres`,
      settings: { ...o.settings },
      exited,
      stop,
    };
  } catch (e) {
    await stop();
    throw e;
  }
}
