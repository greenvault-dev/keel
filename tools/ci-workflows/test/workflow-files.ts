// Reads the workflow files at the repository root and runs one step's `run:` text with bash, the way a runner does,
// with stand-in commands first on PATH. Shared by the structure and the step tests.
import { spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { parse } from "yaml";

export const root: string = fileURLToPath(new URL("../../../", import.meta.url));
export const pkg: string = fileURLToPath(new URL("../", import.meta.url));

export const FILES = ["node-gate.yml", "uv-gate.yml", "renovate.yml", "release.yml"] as const;
export type FileName = (typeof FILES)[number];

export type Node = Record<string, unknown>;
export const isNode = (v: unknown): v is Node =>
  typeof v === "object" && v !== null && !Array.isArray(v);
export const asNode = (v: unknown): Node => (isNode(v) ? v : {});
export const str = (v: unknown): string => (typeof v === "string" ? v : "");
export const asList = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);

export const text = (name: FileName): string =>
  readFileSync(`${root}.github/workflows/${name}`, "utf8");
export const doc = (name: FileName): Node => asNode(parse(text(name)));
export const jobs = (name: FileName): [string, Node][] =>
  Object.entries(asNode(doc(name)["jobs"])).map(([id, job]) => [id, asNode(job)]);
export const job = (name: FileName, id: string): Node =>
  jobs(name).find(([j]) => j === id)?.[1] ?? {};
export const steps = (j: Node): Node[] => asList(j["steps"]).map(asNode);
export const triggers = (name: FileName): string[] => Object.keys(asNode(doc(name)["on"]));
export const inputs = (name: FileName, trigger = "workflow_call"): Node =>
  asNode(asNode(asNode(doc(name)["on"])[trigger])["inputs"]);

/** The `run:` text of the step with this name in this job; throws when there is none, so a rename fails loudly. */
export function runText(name: FileName, jobId: string, stepName: string): string {
  const run = steps(job(name, jobId)).find((s) => s["name"] === stepName)?.["run"];
  if (typeof run !== "string") throw new Error(`${name} ${jobId}: no step "${stepName}"`);
  return run;
}

export interface StepRun {
  readonly status: number;
  /** stdout and stderr together: a step's ::error:: lines go to stdout. */
  readonly log: string;
  /** GITHUB_OUTPUT as key=value pairs. */
  readonly output: Readonly<Record<string, string>>;
  /** GITHUB_ENV as written. */
  readonly githubEnv: string;
  /** One line per stand-in call, as the stand-ins log them to $CALLS. */
  readonly calls: readonly string[];
}

/**
 * Runs `script` with bash -e -o pipefail (a runner's `shell: bash`) in a fresh folder. `stubs` are stand-in
 * commands put first on PATH; they log to $CALLS. `files` are written into the working folder first.
 */
export function runStep(
  script: string,
  o: {
    readonly env?: Readonly<Record<string, string>>;
    readonly stubs?: Readonly<Record<string, string>>;
    readonly files?: Readonly<Record<string, string>>;
    readonly cwd?: string;
  } = {},
): StepRun {
  const dir = mkdtempSync(join(tmpdir(), "ci-workflows-step-"));
  const bin = join(dir, "bin");
  const work = join(dir, "work");
  mkdirSync(bin);
  mkdirSync(work);
  for (const [name, body] of Object.entries(o.stubs ?? {})) {
    writeFileSync(join(bin, name), `#!/usr/bin/env bash\n${body}\n`);
    chmodSync(join(bin, name), 0o755);
  }
  for (const [name, body] of Object.entries(o.files ?? {})) writeFileSync(join(work, name), body);
  const paths = { output: join(dir, "output"), env: join(dir, "env"), calls: join(dir, "calls") };
  for (const p of Object.values(paths)) writeFileSync(p, "");
  writeFileSync(join(dir, "step.sh"), script);
  const result = spawnSync(
    "bash",
    ["--noprofile", "--norc", "-e", "-o", "pipefail", join(dir, "step.sh")],
    {
      cwd: o.cwd ?? work,
      encoding: "utf8",
      env: {
        PATH: `${bin}:${process.env["PATH"] ?? ""}`,
        HOME: dir,
        TMPDIR: dir,
        RUNNER_TEMP: dir,
        GITHUB_OUTPUT: paths.output,
        GITHUB_ENV: paths.env,
        CALLS: paths.calls,
        ...o.env,
      },
    },
  );
  const output: Record<string, string> = {};
  for (const line of readFileSync(paths.output, "utf8").split("\n")) {
    const at = line.indexOf("=");
    if (at > 0) output[line.slice(0, at)] = line.slice(at + 1);
  }
  return {
    status: result.status ?? -1,
    log: `${result.stdout}${result.stderr}`,
    output,
    githubEnv: readFileSync(paths.env, "utf8"),
    calls: readFileSync(paths.calls, "utf8")
      .split("\n")
      .filter((l) => l !== ""),
  };
}
