// The shell inside the workflow steps, run with bash as a runner runs it, with stand-ins for pnpm, uv, docker and
// sleep: input checks, matrix planning, the Postgres settings and port, the exported environment, and the line
// runners.
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { parse } from "yaml";
import {
  asList,
  asNode,
  FILES,
  job,
  pkg,
  root,
  runStep,
  runText,
  steps,
  str,
} from "./workflow-files.ts";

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

// A pipeline into a reader that can stop before its input ends: under pipefail the writer's SIGPIPE fails the
// step whenever it is still writing at that moment.
const EARLY_READER =
  /(?<!\|)\|(?!\|)[ \t]*(?:\\?\n[ \t]*)?(?:head\b|read\b|IFS=\S*[ \t]+read\b|awk\b[^|\n]*\bexit\b|grep\b[^|\n]*[ \t](?:-[A-Za-z]*[qml]|--quiet\b|--silent\b|--max-count|--files-with))/;

/** Every shell text that runs in CI: each `run:` of the five workflow files, and the package's scripts. */
function shellTexts(): [string, string][] {
  const texts: [string, string][] = [];
  for (const name of [...FILES, "ci.yml"]) {
    const workflow = asNode(parse(readFileSync(`${root}.github/workflows/${name}`, "utf8")));
    for (const [id, j] of Object.entries(asNode(workflow["jobs"]))) {
      steps(asNode(j)).forEach((s, i) => {
        if (typeof s["run"] === "string")
          texts.push([`${name} ${id} ${str(s["name"]) || i}`, s["run"]]);
      });
    }
  }
  for (const dir of ["release", "fixtures/scripts"]) {
    for (const file of readdirSync(join(pkg, dir)).filter((f) => f.endsWith(".sh"))) {
      texts.push([`${dir}/${file}`, readFileSync(join(pkg, dir, file), "utf8")]);
    }
  }
  return texts;
}

describe("every shell text", () => {
  it.each([
    'port="$(docker port "${SERVICE}" 5432/tcp | head -n 1)"',
    'echo "$(sed -e \'s/x//\' "${err}" | head -n 1)"',
    "docker ps | grep -q postgres",
    "list |\n  grep -m1 x",
    "git log | grep --quiet x",
    "jq -r . | read -r first",
    "ls | IFS= read -r first",
    "seq 9 | awk '{ print; exit }'",
  ])("the pattern finds %j", (line) => {
    expect(line).toMatch(EARLY_READER);
  });

  it.each([
    "a || head -n 1 file",
    "sed -n -e '1p' \"${err}\"",
    "git ls-files -z | grep -z x",
    'echo "${sum}  ${bin}" | sha256sum -c --quiet',
    "printf '%s;\\n' \"${sql}\" |\n  docker exec -i svc psql",
  ])("the pattern passes %j", (line) => {
    expect(line).not.toMatch(EARLY_READER);
  });

  it("pipes into no reader that can stop before its input ends", () => {
    const texts = shellTexts();
    expect(texts.length).toBeGreaterThan(50);
    expect(texts.filter(([, body]) => EARLY_READER.test(body)).map(([where]) => where)).toEqual([]);
  });
});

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
      { name: "none", file: "", context: "", builds: [] },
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
      {
        name: "app/Dockerfile",
        file: "app/Dockerfile",
        context: "app",
        builds: [
          {
            target: "smoke",
            tag: "keel-smoke-0-0:ci",
            scope: "keel-smoke-app-Dockerfile-smoke",
            runs: [{ run: ["--version"], args: [] }],
          },
        ],
      },
      {
        name: "app/b/Dockerfile in app/b",
        file: "app/b/Dockerfile",
        context: "app/b",
        builds: [
          { target: "", tag: "keel-smoke-1-0:ci", scope: "keel-smoke-app-b-Dockerfile-", runs: [] },
        ],
      },
    ]);
  });

  it("builds the targets of one file and context in one leg, in order, with each run's docker-args", () => {
    const r = run({
      IMAGE_SMOKE: JSON.stringify([
        { file: "Dockerfile", target: "runtime" },
        {
          file: "Dockerfile",
          target: "tools",
          "docker-args": ["--read-only", "--tmpfs=/tmp"],
          runs: [
            { run: "tool --version" },
            { run: ["probe"], "docker-args": ["--user=1000:1000"] },
          ],
        },
        { file: "Dockerfile", context: "other", target: "x" },
        { file: "Dockerfile", target: "runner", run: [] },
      ]),
    });
    expect(r.status).toBe(0);
    const images = asList(JSON.parse(r.output["images"] ?? "")).map(asNode);
    expect(images.map((i) => i["name"])).toEqual(["Dockerfile", "Dockerfile in other"]);
    const builds = asList(images[0]?.["builds"]).map(asNode);
    expect(builds.map((b) => b["target"])).toEqual(["runtime", "tools", "runner"]);
    expect(new Set(builds.map((b) => b["scope"])).size).toBe(3);
    expect(builds[1]?.["runs"]).toEqual([
      { run: "tool --version", args: ["--read-only", "--tmpfs=/tmp"] },
      { run: ["probe"], args: ["--read-only", "--tmpfs=/tmp", "--user=1000:1000"] },
    ]);
    expect(builds[2]?.["runs"]).toEqual([{ run: [], args: [] }]);
  });

  it.each([
    "--network=host",
    "--privileged",
    "-v",
    "--volume=/:/host",
    "--mount=type=bind,src=/,dst=/h",
    "--cap-add=SYS_ADMIN",
    "--env=GITHUB_TOKEN",
    "--security-opt=seccomp=unconfined",
    "--user",
  ])("refuses the docker-args %s", (arg) => {
    const r = run({ IMAGE_SMOKE: JSON.stringify([{ file: "D", run: [], "docker-args": [arg] }]) });
    expect(r.status).not.toBe(0);
    expect(r.log).toContain("::error::image-smoke: docker-args takes");
    const nested = run({
      IMAGE_SMOKE: JSON.stringify([{ file: "D", runs: [{ run: [], "docker-args": [arg] }] }]),
    });
    expect(nested.status).not.toBe(0);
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
    [
      "run together with runs",
      { IMAGE_SMOKE: '[{"file": "D", "run": [], "runs": []}]' },
      "image-smoke: an entry takes run or runs",
    ],
    [
      "a key it does not know",
      { IMAGE_SMOKE: '[{"file": "D", "docker_args": []}]' },
      "image-smoke: an entry takes file",
    ],
    [
      "runs that are no list of runs",
      { IMAGE_SMOKE: '[{"file": "D", "runs": [{"cmd": "x"}]}]' },
      "image-smoke: runs is a list",
    ],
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
      env: {
        IMAGE: DIGEST,
        DATABASE: "app",
        PASSWORD: "ci-password",
        SERVICE: "svc",
        SETTINGS: settings,
        ...env,
      },
      stubs: { docker: DOCKER, sleep: SLEEP, seq: SEQ },
    });

  it("applies each setting as psql variables, restarts, probes over TCP and reads the new port", () => {
    const r = run(
      "max_connections = 200\n# a comment\nshared_preload_libraries=pg_stat_statements, auto_explain\n",
    );
    // Settings go through the database postgres, which exists whatever postgres-db names.
    expect(r.calls.filter((c) => c.includes("psql")).every((c) => c.includes("-d postgres"))).toBe(
      true,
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

  it("reads the first mapping whatever docker port prints after it", () => {
    // More than a pipe holds after the first line: a reader that stops early would leave docker writing into a
    // closed pipe, and the step would fail under pipefail.
    const r = runStep(postgres, {
      env: {
        IMAGE: DIGEST,
        DATABASE: "app",
        PASSWORD: "ci-password",
        SERVICE: "svc",
        SETTINGS: "",
      },
      stubs: {
        docker: DOCKER.replace(
          `port) echo "0.0.0.0:32769"; echo "[::]:32769" ;;`,
          `port) echo "0.0.0.0:32769"; for _ in $(seq 1 20000); do echo "[::]:32769"; done ;;`,
        ),
        sleep: SLEEP,
      },
    });
    expect(r.log).toBe("");
    expect(r.status).toBe(0);
    expect(r.output["port"]).toBe("32769");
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
    ["a database name with a dash", "", { DATABASE: "my-app" }, "postgres-db must be a plain name"],
    ["an empty database name", "", { DATABASE: "" }, "postgres-db must be a plain name"],
    ["an empty password", "", { PASSWORD: "" }, "postgres-password must be a value without spaces"],
    [
      "a password with a space",
      "",
      { PASSWORD: "a b" },
      "postgres-password must be a value without spaces",
    ],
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

  it("runs a $ line through bash, in its place, with nothing on stdin", () => {
    const r = run(
      'typecheck\n$ printf \'sh %s\\n\' "two words" >> "$CALLS"\n$ cat > /dev/null\nlint\n  $   bash -c \'echo "sh $1" >> "$CALLS"\' _ arg\n',
    );
    expect(r.status).toBe(0);
    expect(r.calls).toEqual(["pnpm run typecheck", "sh two words", "pnpm run lint", "sh arg"]);
  });

  it("stops at a $ line that fails, a failure inside a pipeline included", () => {
    const r = run("typecheck\n$ false | true\nlint\n");
    expect(r.status).not.toBe(0);
    expect(r.calls).toEqual(["pnpm run typecheck"]);
  });

  it("does not take a word that only starts with $ for the marker", () => {
    const r = run("$typecheck\n");
    expect(r.calls).toEqual(["pnpm run $typecheck"]);
  });

  it.each([
    ["a $ line without a command", "$  \n", "scripts: a $ line holds no command"],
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

// A scratch git repository: `base` commits the given files, then `head` adds or changes the others on top.
function scratchRepo(base: Record<string, string>, head: Record<string, string>): string {
  const dir = mkdtempSync(join(tmpdir(), "ci-workflows-repo-"));
  const git = (...args: string[]) => {
    const r = spawnSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", ...args], {
      cwd: dir,
      encoding: "utf8",
    });
    if (r.status !== 0) throw new Error(r.stderr);
  };
  const write = (files: Record<string, string>) => {
    for (const [name, body] of Object.entries(files)) {
      mkdirSync(join(dir, name, ".."), { recursive: true });
      writeFileSync(join(dir, name), body);
    }
  };
  git("init", "-q");
  write(base);
  git("add", "-A");
  git("commit", "-qm", "base");
  write(head);
  git("add", "-A");
  git("commit", "-q", "--allow-empty", "-m", "head");
  return dir;
}

const NUL_LIST = (path: string): string[] =>
  readFileSync(path, "utf8")
    .split("\0")
    .filter((f) => f !== "");

describe("squawk's file selection", () => {
  const text = runText("node-gate.yml", "check", "squawk files");
  const MIGRATIONS = {
    "db/m/001.sql": "select 1;\n",
    "db/m/002.sql": "select 2;\n",
    "README.md": "x\n",
  };
  const run = (env: Record<string, string>, cwd: string) => {
    const temp = mkdtempSync(join(tmpdir(), "ci-workflows-squawk-"));
    const r = runStep(text, {
      cwd,
      env: {
        GLOBS: "db/**/*.sql",
        SCOPE: "all",
        CONFIG: "",
        EXCLUDE: "",
        RUNNER_TEMP: temp,
        ...env,
      },
    });
    return { ...r, files: r.status === 0 ? NUL_LIST(join(temp, "keel-squawk-files")) : [] };
  };

  it("lints every matched file by default, on any event", () => {
    const repo = scratchRepo(MIGRATIONS, { "db/m/003.sql": "select 3;\n" });
    const r = run({ GITHUB_EVENT_NAME: "pull_request" }, repo);
    expect(r.status).toBe(0);
    expect(r.output["count"]).toBe("3");
    expect(r.files).toEqual(["db/m/001.sql", "db/m/002.sql", "db/m/003.sql"]);
  });

  it("lints only what a pull request adds or changes with scope changed, and everything elsewhere", () => {
    const repo = scratchRepo(MIGRATIONS, {
      "db/m/002.sql": "select 22;\n",
      "db/m/003.sql": "select 3;\n",
    });
    const pr = run({ SCOPE: "changed", GITHUB_EVENT_NAME: "pull_request" }, repo);
    expect(pr.status).toBe(0);
    expect(pr.files).toEqual(["db/m/002.sql", "db/m/003.sql"]);
    for (const event of ["merge_group", "push"]) {
      const whole = run({ SCOPE: "changed", GITHUB_EVENT_NAME: event }, repo);
      expect(whole.files, event).toHaveLength(3);
    }
  });

  it("selects relative to the working directory and skips squawk when a pull request changes no migration", () => {
    const repo = scratchRepo({ "app/db/001.sql": "select 1;\n" }, { "app/README.md": "y\n" });
    const r = run(
      { GLOBS: "./db/*.sql", SCOPE: "changed", GITHUB_EVENT_NAME: "pull_request" },
      join(repo, "app"),
    );
    expect(r.status).toBe(0);
    expect(r.output["count"]).toBe("0");
    const changed = scratchRepo(
      { "app/db/001.sql": "select 1;\n" },
      { "app/db/002.sql": "select 2;\n" },
    );
    const c = run(
      { GLOBS: "./db/*.sql", SCOPE: "changed", GITHUB_EVENT_NAME: "pull_request" },
      join(changed, "app"),
    );
    expect(c.files).toEqual(["./db/002.sql"]);
  });

  it("accepts rules to exclude when no config lists excluded_rules", () => {
    const repo = scratchRepo({ ...MIGRATIONS, ".squawk.toml": 'pg_version = "17.0"\n' }, {});
    const r = run(
      { EXCLUDE: "prefer-robust-stmts\nban-drop-column", CONFIG: ".squawk.toml" },
      repo,
    );
    expect(r.status).toBe(0);
  });

  it.each([
    ["a scope it does not know", { SCOPE: "some" }, "squawk-scope is all or changed"],
    ["a config that is no file", { CONFIG: "missing.toml" }, "squawk-config names no file"],
    [
      "a rule that is no name",
      { EXCLUDE: "a,b" },
      "squawk-exclude needs space-separated rule names",
    ],
    ["globs that match nothing", { GLOBS: "none/*.sql" }, "squawk matches no file"],
  ])("refuses %s", (_, env, message) => {
    const repo = scratchRepo(MIGRATIONS, {});
    const r = run(env, repo);
    expect(r.status).not.toBe(0);
    expect(r.log).toContain(`::error::${message}`);
  });

  it("refuses squawk-exclude beside a config's excluded_rules, found or named", () => {
    const repo = scratchRepo(
      {
        ...MIGRATIONS,
        ".squawk.toml": 'excluded_rules = ["require-lock-timeout"]\n',
        "x/s.toml": "excluded_rules = []\n",
      },
      {},
    );
    for (const env of [
      { EXCLUDE: "prefer-robust-stmts" },
      { EXCLUDE: "prefer-robust-stmts", CONFIG: "x/s.toml" },
    ]) {
      const r = run(env, repo);
      expect(r.status).not.toBe(0);
      expect(r.log).toContain("::error::squawk-exclude would replace the excluded_rules");
    }
  });

  it("refuses scope changed on a pull request checked out without its base", () => {
    const repo = scratchRepo(MIGRATIONS, {});
    const shallow = mkdtempSync(join(tmpdir(), "ci-workflows-shallow-"));
    spawnSync("git", ["clone", "-q", "--depth=1", `file://${repo}`, shallow]);
    const r = run({ SCOPE: "changed", GITHUB_EVENT_NAME: "pull_request" }, shallow);
    expect(r.status).not.toBe(0);
    expect(r.log).toContain("::error::squawk-scope changed needs fetch-depth 2");
  });

  it("passes the config and the joined rules to squawk", () => {
    const squawk = runText("node-gate.yml", "check", "squawk");
    expect(squawk).toContain('args+=("--config=${CONFIG}")');
    expect(squawk).toContain('args+=("--exclude=$(IFS=,; echo "${rules[*]}")")');
    expect(squawk).toContain('"${bin}" "${args[@]}" "${files[@]}"');
  });
});

describe("the shell steps", () => {
  const files = runText("node-gate.yml", "check", "shell files");
  const scripts = {
    "a.sh": "#!/usr/bin/env bash\necho a\n",
    "a.test.sh": '#!/usr/bin/env bash\nprintf "test %s\\n" "$#" >> "$CALLS"\n',
  };
  const run = (env: Record<string, string>, extra: Record<string, string> = {}) => {
    const temp = mkdtempSync(join(tmpdir(), "ci-workflows-shell-"));
    const r = runStep(files, {
      env: { GLOBS: "*.sh", SEVERITY: "style", RUNNER_TEMP: temp, ...env },
      files: { ...scripts, ...extra },
    });
    return { ...r, temp };
  };

  it("parses every matched script and lists them for the later steps", () => {
    const r = run({ SEVERITY: "off" });
    expect(r.status).toBe(0);
    expect(NUL_LIST(join(r.temp, "keel-shell-files"))).toEqual(["a.sh", "a.test.sh"]);
  });

  it.each([
    ["a severity it does not know", { SEVERITY: "warn" }, {}, "shellcheck-severity is style"],
    ["globs that match nothing", { GLOBS: "*.bash" }, {}, "shell matches no file"],
  ])("refuses %s", (_, env, extra, message) => {
    const r = run(env, extra);
    expect(r.status).not.toBe(0);
    expect(r.log).toContain(`::error::${message}`);
  });

  it("fails on a script that does not parse, whatever the severity", () => {
    const r = run({ SEVERITY: "off" }, { "b.sh": "if then\n" });
    expect(r.status).not.toBe(0);
  });

  it("runs shellcheck at the chosen severity, and skips it only when off", () => {
    const check = steps(job("node-gate.yml", "check")).find((s) => s["name"] === "shellcheck");
    expect(check?.["if"]).toBe("inputs.shell != '' && inputs.shellcheck-severity != 'off'");
    expect(str(check?.["run"])).toContain('--severity="${SEVERITY}" "${files[@]}"');
  });

  it("runs every listed *.test.sh, and nothing else", () => {
    const temp = mkdtempSync(join(tmpdir(), "ci-workflows-shell-tests-"));
    const work = mkdtempSync(join(tmpdir(), "ci-workflows-shell-work-"));
    for (const [name, body] of Object.entries(scripts)) writeFileSync(join(work, name), body);
    writeFileSync(join(temp, "keel-shell-files"), "a.sh\0a.test.sh\0");
    const r = runStep(runText("node-gate.yml", "check", "shell tests"), {
      cwd: work,
      env: { RUNNER_TEMP: temp },
    });
    expect(r.status).toBe(0);
    expect(r.calls).toEqual(["test 0"]);
  });
});

describe("image-smoke's build and runs", () => {
  const BUILDS = JSON.stringify([
    { target: "runtime", tag: "keel-smoke-0-0:ci", scope: "s-runtime", runs: [] },
    {
      target: "tools",
      tag: "keel-smoke-0-1:ci",
      scope: "s-tools",
      runs: [
        { run: "tool --version && test -f /app/x", args: ["--read-only", "--tmpfs=/tmp"] },
        { run: ["--input-type=module", "-e", "a b"], args: ["--user=1000:1000"] },
        { run: [], args: [] },
      ],
    },
  ]);
  const DOCKER_LOG = `printf 'docker'  >> "$CALLS"; printf ' [%s]' "$@" >> "$CALLS"; printf '\\n' >> "$CALLS"; cat > /dev/null`;

  it("builds every target in order on one builder, reading every scope and writing its own", () => {
    const r = runStep(runText("node-gate.yml", "image-smoke", "build"), {
      env: { FILE: "app/Dockerfile", CONTEXT: "app", BUILDS },
      stubs: { docker: DOCKER_LOG },
    });
    expect(r.status).toBe(0);
    const from =
      "[--cache-from] [type=gha,scope=s-runtime] [--cache-from] [type=gha,scope=s-tools]";
    expect(r.calls).toEqual([
      `docker [buildx] [build] [--file] [app/Dockerfile] [--provenance=false] [--target] [runtime] ${from} [--cache-to] [type=gha,mode=max,scope=s-runtime] [app]`,
      `docker [buildx] [build] [--file] [app/Dockerfile] [--provenance=false] [--target] [tools] ${from} [--cache-to] [type=gha,mode=max,scope=s-tools] [--load] [--tag] [keel-smoke-0-1:ci] [app]`,
    ]);
  });

  it("runs each run without network, with its docker-args before the image, and nothing on stdin", () => {
    const r = runStep(runText("node-gate.yml", "image-smoke", "run"), {
      env: { BUILDS },
      stubs: { docker: DOCKER_LOG },
    });
    expect(r.status).toBe(0);
    expect(r.calls).toEqual([
      "docker [run] [--rm] [--network=none] [--read-only] [--tmpfs=/tmp] [--entrypoint] [/bin/sh] [keel-smoke-0-1:ci] [-c] [tool --version && test -f /app/x]",
      "docker [run] [--rm] [--network=none] [--user=1000:1000] [keel-smoke-0-1:ci] [--input-type=module] [-e] [a b]",
      "docker [run] [--rm] [--network=none] [keel-smoke-0-1:ci]",
    ]);
  });

  it("stops at the first run that fails", () => {
    const r = runStep(runText("node-gate.yml", "image-smoke", "run"), {
      env: { BUILDS },
      stubs: { docker: `${DOCKER_LOG}; exit 1` },
    });
    expect(r.status).not.toBe(0);
    expect(r.calls).toHaveLength(1);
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

  it("runs a db-setup $ line through bash, in its place", () => {
    const r = runStep(runText("uv-gate.yml", "check", "db-setup"), {
      env: {
        LINES: 'python -m app.setup\n$ echo "sh $((1 + 1))" >> "$CALLS"\npython -m app.seed\n',
      },
      stubs: { uv: UV },
    });
    expect(r.status).toBe(0);
    expect(r.calls).toEqual([
      "uv run --no-sync python -m app.setup",
      "sh 2",
      "uv run --no-sync python -m app.seed",
    ]);
    const empty = runStep(runText("uv-gate.yml", "check", "db-setup"), {
      env: { LINES: "$\n" },
      stubs: { uv: UV },
    });
    expect(empty.status).not.toBe(0);
    expect(empty.log).toContain("::error::db-setup: a $ line holds no command");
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

describe("the release tags", () => {
  it("fails when a planned tag was not created, and pushes when all exist", () => {
    const temp = mkdtempSync(join(tmpdir(), "ci-workflows-tags-"));
    mkdirSync(join(temp, "release"));
    writeFileSync(
      join(temp, "release/publish-plan.json"),
      JSON.stringify({
        plan: [
          [{ kind: "publish", name: "@keel-kit/a", version: "1.0.0" }],
          [{ kind: "tag-only", name: "@keel-kit/b", version: "2.0.0" }],
        ],
      }),
    );
    const push = (missing: string) =>
      runStep(runText("release.yml", "publish", "push the tags"), {
        cwd: root,
        env: { RUNNER_TEMP: temp, TOKEN: "t" },
        stubs: {
          base64: "echo encoded",
          git: `case "$*" in *${missing}) exit 1;; *push*) echo push >> "$CALLS";; esac`,
        },
      });
    const failed = push("@keel-kit/b@2.0.0");
    expect(failed.status).toBe(1);
    expect(failed.calls).toEqual([]);
    const pushed = push("no-such-tag");
    expect(pushed.status).toBe(0);
    expect(pushed.calls).toEqual(["push"]);
  });
});
