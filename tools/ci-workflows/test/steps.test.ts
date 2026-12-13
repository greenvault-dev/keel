// The shell inside the workflow steps, run with bash as a runner runs it, with stand-ins for pnpm, uv, docker and
// sleep: input checks, matrix planning, the Postgres settings and port, the exported environment, and the line
// runners.
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { job, root, runStep, runText, steps } from "./workflow-files.ts";

const DIGEST = `postgres:17@sha256:${"a".repeat(64)}`;
const SCRIPTS_JSON = JSON.stringify({
  scripts: { typecheck: "", lint: "", "format:check": "", test: "", build: "", check: "" },
});

// pnpm and uv log each call; a `lint` script reads all of stdin, as a command that swallowed the remaining lines
// of a `while read` loop would.
const PNPM = `printf 'pnpm %s\\n' "$*" >> "$CALLS"; if [[ "$2" == lint ]]; then cat > /dev/null; fi`;
const UV = `printf 'uv %s\\n' "$*" >> "$CALLS"; cat > /dev/null`;
// docker: `exec -i` logs its stdin; pg_isready fails while $DOWN is set; port prints the post-restart mapping.
const DOCKER = `printf 'docker %s\\n' "$*" >> "$CALLS"
case "$1" in
  exec)
    if [[ "$2" == -i ]]; then printf 'stdin %s\\n' "$(cat)" >> "$CALLS"; fi
    if [[ "$*" == *pg_isready* && -n "\${DOWN:-}" ]]; then exit 2; fi ;;
  port) echo "0.0.0.0:32769"; echo "[::]:32769" ;;
esac`;
const SLEEP = "true";
// The readiness loop's count: one try instead of sixty.
const SEQ = "echo 1";

describe("node-gate plan", () => {
  const plan = runText("node-gate.yml", "plan", "plan the matrices");
  const run = (env: Record<string, string>) =>
    runStep(plan, {
      env: { FLOOR_NODES: "", FLOOR_SCRIPTS: "test", IMAGE_SMOKE: "", WORKDIR: ".", ...env },
    });

  it("gives one placeholder leg each for empty inputs", () => {
    const r = run({});
    expect(r.status).toBe(0);
    expect(JSON.parse(r.output["floors"] ?? "")).toEqual(["none"]);
    expect(JSON.parse(r.output["images"] ?? "")).toEqual([
      { name: "none", file: "", context: "", target: "", run: "", tag: "", scope: "" },
    ]);
  });

  it("gives a leg per floor and per image, with paths under the working directory", () => {
    const r = run({
      FLOOR_NODES: "22.18.0\n24.11.0",
      WORKDIR: "app",
      IMAGE_SMOKE:
        '[{"file": "Dockerfile", "target": "smoke", "run": ["--version"]}, {"file": "b/Dockerfile", "context": "b"}]',
    });
    expect(r.status).toBe(0);
    expect(JSON.parse(r.output["floors"] ?? "")).toEqual(["22.18.0", "24.11.0"]);
    const images: unknown = JSON.parse(r.output["images"] ?? "");
    expect(images).toEqual([
      expect.objectContaining({
        file: "app/Dockerfile",
        context: "app",
        target: "smoke",
        run: '["--version"]',
      }),
      expect.objectContaining({ file: "app/b/Dockerfile", context: "app/b", target: "", run: "" }),
    ]);
  });

  it.each([
    ["a version that is not x.y.z", { FLOOR_NODES: "22" }, "floor-nodes"],
    [
      "floors without floor-scripts",
      { FLOOR_NODES: "22.18.0", FLOOR_SCRIPTS: "# none\n" },
      "floor-nodes is set, but floor-scripts",
    ],
    ["image-smoke that is not an array", { IMAGE_SMOKE: '{"file": "Dockerfile"}' }, "image-smoke"],
    ["an entry without a file", { IMAGE_SMOKE: '[{"target": "x"}]' }, "image-smoke"],
    ["a run that is a number", { IMAGE_SMOKE: '[{"file": "D", "run": 3}]' }, "image-smoke"],
    [
      "a run array holding a number",
      { IMAGE_SMOKE: '[{"file": "D", "run": ["a", 1]}]' },
      "image-smoke",
    ],
    ["a target that is no string", { IMAGE_SMOKE: '[{"file": "D", "target": 1}]' }, "image-smoke"],
  ])("refuses %s", (_, env, input) => {
    const r = run(env);
    expect(r.status).not.toBe(0);
    expect(r.log).toContain(`::error::${input}`);
  });
});

describe("the Postgres steps", () => {
  const postgres = runText("node-gate.yml", "check", "postgres");
  const run = (settings: string, env: Record<string, string> = {}) =>
    runStep(postgres, {
      env: { IMAGE: DIGEST, SERVICE: "svc", SETTINGS: settings, ...env },
      stubs: { docker: DOCKER, sleep: SLEEP, seq: SEQ },
    });

  it("applies each setting as psql variables, restarts, probes over TCP and reads the new port", () => {
    const r = run(
      "max_connections = 200\n# a comment\nshared_preload_libraries=pg_stat_statements, auto_explain\n",
    );
    expect(r.status).toBe(0);
    expect(r.output["port"]).toBe("32769");
    expect(r.calls).toContain("stdin ALTER SYSTEM SET max_connections = :'v0';");
    expect(r.calls).toContain("stdin ALTER SYSTEM SET shared_preload_libraries = :'v0', :'v1';");
    expect(r.calls.join("\n")).toContain("-v v0=pg_stat_statements -v v1=auto_explain");
    expect(r.calls.join("\n")).toContain("-v v0=200");
    expect(r.calls).toContain("docker restart svc");
    const probes = r.calls.filter((c) => c.includes("pg_isready"));
    expect(probes.length).toBeGreaterThan(0);
    for (const probe of probes) expect(probe).toContain("-h 127.0.0.1");
    // The port is read after the restart.
    expect(r.calls.findIndex((c) => c.startsWith("docker port"))).toBeGreaterThan(
      r.calls.indexOf("docker restart svc"),
    );
  });

  it("keeps a value with commas whole for a setting that is no list", () => {
    const r = run("log_line_prefix=%m, %p ");
    expect(r.calls).toContain("stdin ALTER SYSTEM SET log_line_prefix = :'v0';");
    expect(r.calls.join("\n")).toContain("-v v0=%m, %p");
  });

  it("restarts nothing without settings", () => {
    const r = run("");
    expect(r.status).toBe(0);
    expect(r.calls.some((c) => c.startsWith("docker restart"))).toBe(false);
  });

  it.each([
    [
      "an image without a digest",
      "",
      { IMAGE: "postgres:17" },
      "postgres-image must be pinned by digest",
    ],
    ["a line without =", "max_connections", {}, "postgres-settings needs name=value lines"],
    ["a name that is SQL", "x; DROP TABLE t=1", {}, "postgres-settings needs name=value lines"],
    ["an empty list element", "search_path=a,,b", {}, "empty list element"],
    ["a server that does not come back", "", { DOWN: "1" }, "did not accept connections"],
  ])("refuses %s", (_, settings, env, message) => {
    const r = run(settings, env);
    expect(r.status).not.toBe(0);
    expect(r.log).toContain(message);
  });
});

describe("the environment step", () => {
  const environment = runText("node-gate.yml", "check", "environment");
  const run = (env: Record<string, string>) =>
    runStep(environment, {
      env: { PORT: "", POSTGRES_ENV: "", SETTINGS: "", EXTRA_ENV: "", ...env },
    });

  it("exports both inputs under a random delimiter with {{port}} expanded", () => {
    const r = run({
      PORT: "32769",
      POSTGRES_ENV: "DATABASE_URL=postgres://postgres:postgres@127.0.0.1:{{port}}/postgres\n",
      EXTRA_ENV: "# comment\nTZ=Etc/UTC\n",
    });
    expect(r.status).toBe(0);
    const lines = r.githubEnv.split("\n");
    const delimiter = (lines[0] ?? "").split("<<")[1] ?? "";
    expect(delimiter).toMatch(/^EOF_[0-9a-f]{32}$/);
    expect(lines).toEqual([
      `DATABASE_URL<<${delimiter}`,
      "postgres://postgres:postgres@127.0.0.1:32769/postgres",
      delimiter,
      `TZ<<${delimiter}`,
      "Etc/UTC",
      delimiter,
      "",
    ]);
  });

  it.each([
    ["a GITHUB_ key", { EXTRA_ENV: "GITHUB_PATH=/x" }, "env needs KEY=VALUE lines"],
    ["a RUNNER_ key", { EXTRA_ENV: "RUNNER_TEMP=/x" }, "env needs KEY=VALUE lines"],
    ["a key that is no name", { EXTRA_ENV: "A-B=1" }, "env needs KEY=VALUE lines"],
    [
      "{{port}} without Postgres",
      { EXTRA_ENV: "URL=x:{{port}}" },
      "env uses {{port}}, but no Postgres runs",
    ],
    [
      "postgres-env without an image",
      { POSTGRES_ENV: "URL=x" },
      "postgres-env is set, but postgres-image is empty",
    ],
    [
      "postgres-settings without an image",
      { SETTINGS: "max_connections=200" },
      "postgres-settings is set, but postgres-image is empty",
    ],
  ])("refuses %s", (_, env, message) => {
    const r = run(env);
    expect(r.status).not.toBe(0);
    expect(r.log).toContain(`::error::${message}`);
    expect(r.githubEnv).toBe("");
  });
});

describe("the line runners", () => {
  const LINE_STEPS = [
    ["check", "db-setup"],
    ["check", "scripts"],
    ["floor", "db-setup"],
    ["floor", "floor-scripts"],
  ] as const;
  const scripts = runText("node-gate.yml", "check", "scripts");
  const run = (lines: string) =>
    runStep(scripts, {
      env: { INPUT: "scripts", LINES: lines },
      stubs: { pnpm: PNPM },
      files: { "package.json": SCRIPTS_JSON },
    });

  it("is one text in every step that runs lines", () => {
    const texts = LINE_STEPS.map(([j, s]) => runText("node-gate.yml", j, s));
    expect(new Set(texts).size).toBe(1);
    for (const [j, s] of LINE_STEPS) {
      const env = steps(job("node-gate.yml", j)).find((x) => x["name"] === s)?.["env"];
      expect(env, `${j} ${s}`).toMatchObject({ INPUT: s });
    }
  });

  it("runs every line, even after a command that reads stdin", () => {
    const r = run("typecheck\nlint\nformat:check\ntest\nbuild\n");
    expect(r.status).toBe(0);
    expect(r.calls).toEqual([
      "pnpm run typecheck",
      "pnpm run lint",
      "pnpm run format:check",
      "pnpm run test",
      "pnpm run build",
    ]);
  });

  it("passes flags and their values through as words", () => {
    const r = run(
      "check --step test --changed --base HEAD^1\n--filter @scope/copy catalog-cost --runs 3 --budget\ntest -- lint\n",
    );
    expect(r.status).toBe(0);
    expect(r.calls).toEqual([
      "pnpm run check --step test --changed --base HEAD^1",
      "pnpm run --filter @scope/copy catalog-cost --runs 3 --budget",
      "pnpm run test -- lint",
    ]);
  });

  it.each([
    [
      "the space-separated form",
      "typecheck lint format:check test build",
      "scripts: a line names the scripts",
    ],
    ["no command", "# nothing\n\n", "scripts lists no command"],
  ])("refuses %s", (_, lines, message) => {
    const r = run(lines);
    expect(r.status).not.toBe(0);
    expect(r.log).toContain(`::error::${message}`);
    expect(r.calls).toEqual([]);
  });
});

const uvSteps = (value: string) =>
  runStep(runText("uv-gate.yml", "check", "steps"), { env: { STEPS: value }, stubs: { uv: UV } });

describe("uv-gate", () => {
  it("runs the steps in order from the lock, each once", () => {
    const r = uvSteps("ruff-check ruff-format\npytest ty");
    expect(r.status).toBe(0);
    expect(r.calls).toEqual([
      "uv run --no-sync ruff check",
      "uv run --no-sync ruff format --check",
      "uv run --no-sync pytest",
      "uv run --no-sync ty check",
    ]);
  });

  it.each([
    ["an unknown step, before anything runs", "pytest mypy", "unknown step"],
    ["no step", "  ", "steps lists nothing"],
  ])("refuses %s", (_, value, message) => {
    const r = uvSteps(value);
    expect(r.status).not.toBe(0);
    expect(r.log).toContain(message);
    expect(r.calls).toEqual([]);
  });

  it("runs every db-setup line, even after a command that reads stdin", () => {
    const r = runStep(runText("uv-gate.yml", "check", "db-setup"), {
      env: { LINES: "python -m app.setup\n# skip\npython -m app.seed --fast\n" },
      stubs: { uv: UV },
    });
    expect(r.status).toBe(0);
    expect(r.calls).toEqual([
      "uv run --no-sync python -m app.setup",
      "uv run --no-sync python -m app.seed --fast",
    ]);
  });
});

const renovateRepositories = (list: string) =>
  runStep(runText("renovate.yml", "renovate", "repositories"), {
    env: { LIST: list, OWNER: "octo-org", SELF: "octo-org/app" },
  });

describe("renovate's repositories", () => {
  it.each([
    ["", { owner: "octo-org", names: "app", list: "octo-org/app" }],
    [
      " octo-org/a, octo-org/b ,",
      { owner: "octo-org", names: "a,b", list: "octo-org/a,octo-org/b" },
    ],
  ])("scopes the token to the owner and names of %j", (list, want) => {
    const r = renovateRepositories(list);
    expect(r.status).toBe(0);
    expect(r.output).toEqual(want);
  });

  it.each([
    ["another owner", "other-org/a", "every repository must belong to octo-org"],
    ["a name without owner", "a", "owner/name"],
  ])("refuses %s", (_, list, message) => {
    const r = renovateRepositories(list);
    expect(r.status).not.toBe(0);
    expect(r.log).toContain(message);
  });
});

describe("the snapshot publish loop", () => {
  it("publishes every planned tarball under the tag, even after a command that reads stdin", () => {
    const temp = mkdtempSync(join(tmpdir(), "ci-workflows-pack-"));
    mkdirSync(join(temp, "release"));
    writeFileSync(
      join(temp, "release", "publish-plan.json"),
      JSON.stringify({
        version: 1,
        plan: [
          [
            {
              kind: "publish",
              name: "@scope/a",
              version: "0.0.0-pr-7",
              tarball: { path: "packages/a.tgz" },
            },
          ],
          [
            {
              kind: "publish",
              name: "@scope/b",
              version: "0.0.0-pr-7",
              tarball: { path: "packages/b.tgz" },
            },
          ],
        ],
      }),
    );
    const r = runStep(
      runText("release.yml", "snapshot-publish", "publish the scanned tarballs under pr-<N>"),
      {
        cwd: root,
        env: { TAG: "pr-7", RUNNER_TEMP: temp },
        stubs: { pnpm: `printf 'pnpm %s\\n' "$*" >> "$CALLS"; cat > /dev/null` },
      },
    );
    expect(r.status).toBe(0);
    expect(r.calls).toEqual([
      `pnpm publish ${temp}/release/packages/a.tgz --tag pr-7 --access public --provenance --no-git-checks`,
      `pnpm publish ${temp}/release/packages/b.tgz --tag pr-7 --access public --provenance --no-git-checks`,
    ]);
  });
});
