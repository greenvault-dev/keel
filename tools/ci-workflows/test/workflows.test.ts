// The invariants of the workflow files at the repository root: the gate shape, how values reach the shell,
// secrets, pins, the shared Postgres steps, the release's trust boundary and arming, and the README.
import { readFileSync } from "node:fs";
import { checkActionPins } from "@keel-kit/consumer-check";
import { describe, expect, it } from "vitest";
import {
  asList,
  asNode,
  doc,
  FILES,
  type FileName,
  inputs,
  job,
  jobs,
  type Node,
  pkg,
  root,
  steps,
  str,
  text,
  triggers,
} from "./workflow-files.ts";

const GATES = ["node-gate.yml", "uv-gate.yml"] as const satisfies readonly FileName[];
const byText = (a: string, b: string): number => a.localeCompare(b);
const runs = (j: Node): string[] => steps(j).map((s) => str(s["run"]));
const json = (v: unknown): string => JSON.stringify(v) ?? "";
const count = (s: string, re: RegExp): number => s.match(re)?.length ?? 0;
const releaseJob = (id: string): Node => job("release.yml", id);
const manifest = (path: string): Node => asNode(JSON.parse(readFileSync(path, "utf8")));
const leakTermUsers = (name: FileName): string[] =>
  jobs(name).flatMap(([id, j]) =>
    steps(j)
      .filter((s) => json(s).includes("leak-terms") || json(s).includes("KEEL_LEAK_TERMS"))
      .map((s) => `${id}: ${str(s["name"])}`),
  );
const runsOn = (name: FileName, id: string): unknown => job(name, id)["runs-on"];
const checkEnv = (stepName: string, key: string): string =>
  str(
    asNode(steps(job("node-gate.yml", "check")).find((s) => s["name"] === stepName)?.["env"])[key],
  );

describe("the gates", () => {
  it.each(GATES)("%s is called only, with no workflow-level concurrency", (name) => {
    expect(triggers(name)).toEqual(["workflow_call"]);
    expect(doc(name)).not.toHaveProperty("concurrency");
  });

  it.each(GATES)("%s: only the aggregate gate has an if:, and it needs every other job", (name) => {
    const all = jobs(name);
    const gate = job(name, "gate");
    expect(gate["if"]).toBe("always()");
    const others = all.filter(([id]) => id !== "gate");
    expect(others.filter(([, j]) => "if" in j).map(([id]) => id)).toEqual([]);
    expect(asList(gate["needs"]).map(str).toSorted(byText)).toEqual(
      others.map(([id]) => id).toSorted(byText),
    );
    expect(runs(gate).join("\n")).toContain('all(.value.result == "success")');
  });

  it("node-gate keeps the designed inputs and defaults", () => {
    const declared = inputs("node-gate.yml");
    const designed = [
      "working-directory",
      "scripts",
      "floor-nodes",
      "floor-scripts",
      "fetch-depth",
      "node-version-file",
      "postgres-image",
      "postgres-db",
      "postgres-password",
      "postgres-env",
      "postgres-settings",
      "db-setup",
      "env",
      "squawk",
      "squawk-scope",
      "squawk-config",
      "squawk-exclude",
      "shell",
      "shellcheck-severity",
      "image-smoke",
      "guards",
      "runs-on",
      "image-runs-on",
      "light-runs-on",
      "timeout-minutes",
    ];
    expect(Object.keys(declared).toSorted(byText)).toEqual(designed.toSorted(byText));
    const scripts = str(asNode(declared["scripts"])["default"]).trim().split("\n");
    expect(scripts).toEqual(["typecheck", "lint", "format:check", "test", "build"]);
    expect(asNode(declared["guards"])["default"]).toBe(true);
    expect(asNode(declared["runs-on"])["default"]).toBe('"ubuntu-24.04"');
    expect(asNode(declared["timeout-minutes"])["default"]).toBe(15);
    // Today's behaviour for callers that set none of the later inputs.
    expect(
      Object.fromEntries(Object.entries(declared).map(([k, v]) => [k, asNode(v)["default"]])),
    ).toMatchObject({
      "postgres-db": "postgres",
      "postgres-password": "postgres",
      "squawk-scope": "all",
      "squawk-config": "",
      "squawk-exclude": "",
      "shellcheck-severity": "style",
      "image-runs-on": "",
      "light-runs-on": '"ubuntu-24.04"',
    });
    const secrets = asNode(asNode(asNode(doc("node-gate.yml")["on"])["workflow_call"])["secrets"]);
    expect(asNode(secrets["leak-terms"])["required"]).toBe(false);
    expect(jobs("node-gate.yml").map(([id]) => id)).toEqual([
      "plan",
      "check",
      "floor",
      "image-smoke",
      "gate",
    ]);
  });

  it("uv-gate keeps the designed inputs and defaults", () => {
    const declared = inputs("uv-gate.yml");
    expect(Object.keys(declared).toSorted(byText)).toEqual(
      [
        "working-directory",
        "steps",
        "uv-version",
        "postgres-image",
        "postgres-db",
        "postgres-password",
        "postgres-env",
        "postgres-settings",
        "db-setup",
        "env",
        "runs-on",
        "light-runs-on",
        "timeout-minutes",
      ].toSorted(byText),
    );
    expect(asNode(declared["steps"])["default"]).toBe("ruff-check ruff-format pytest");
    expect(asNode(declared["runs-on"])["default"]).toBe('"ubuntu-24.04"');
    expect(jobs("uv-gate.yml").map(([id]) => id)).toEqual(["check", "gate"]);
    const sync = steps(job("uv-gate.yml", "check")).find((s) =>
      str(s["run"]).startsWith("uv sync"),
    );
    expect(sync?.["run"]).toBe("uv sync --locked");
  });

  it("the Postgres steps and service are one copy in node-gate's two jobs and in uv-gate", () => {
    const block = /# keel:postgres-begin[\s\S]*?# keel:postgres-end/g;
    const copies = [
      ...text("node-gate.yml").matchAll(block),
      ...text("uv-gate.yml").matchAll(block),
    ].map((m) => m[0]);
    expect(copies).toHaveLength(3);
    expect(new Set(copies).size).toBe(1);
    // The floor job differs in its image only: its placeholder leg starts no service.
    const services = [
      job("node-gate.yml", "check"),
      job("node-gate.yml", "floor"),
      job("uv-gate.yml", "check"),
    ].map((j) =>
      json(j["services"]).replace(
        "${{ matrix.node != 'none' && inputs.postgres-image || '' }}",
        "${{ inputs.postgres-image }}",
      ),
    );
    expect(new Set(services).size).toBe(1);
    // The health check probes over TCP: the image's init server listens on the socket only.
    expect(services[0]).toContain("pg_isready -h 127.0.0.1");
    expect(
      asNode(asNode(asNode(job("node-gate.yml", "floor")["services"])["postgres"]))["image"],
    ).toBe("${{ matrix.node != 'none' && inputs.postgres-image || '' }}");
    expect(json(asNode(asNode(job("uv-gate.yml", "check")["services"])["postgres"])["env"])).toBe(
      json({
        POSTGRES_DB: "${{ inputs.postgres-db }}",
        POSTGRES_PASSWORD: "${{ inputs.postgres-password }}",
      }),
    );
  });

  it("runs the bookkeeping jobs and placeholder legs on the light runner, image legs on theirs", () => {
    expect(runsOn("node-gate.yml", "plan")).toBe("${{ fromJSON(inputs.light-runs-on) }}");
    expect(runsOn("node-gate.yml", "gate")).toBe("${{ fromJSON(inputs.light-runs-on) }}");
    expect(runsOn("uv-gate.yml", "gate")).toBe("${{ fromJSON(inputs.light-runs-on) }}");
    expect(runsOn("node-gate.yml", "check")).toBe("${{ fromJSON(inputs.runs-on) }}");
    expect(runsOn("uv-gate.yml", "check")).toBe("${{ fromJSON(inputs.runs-on) }}");
    expect(runsOn("node-gate.yml", "floor")).toBe(
      "${{ fromJSON(matrix.node == 'none' && inputs.light-runs-on || inputs.runs-on) }}",
    );
    expect(runsOn("node-gate.yml", "image-smoke")).toBe(
      "${{ fromJSON(matrix.image.file == '' && inputs.light-runs-on || inputs.image-runs-on || inputs.runs-on) }}",
    );
  });

  it("hands the cache service to buildx without a secret, masking its token", () => {
    const expose = steps(job("node-gate.yml", "image-smoke")).find(
      (s) => s["name"] === "expose the cache service",
    );
    const script = str(asNode(expose?.["with"])["script"]);
    const keys = [...script.matchAll(/"([A-Z_0-9]+)"/g)].map((m) => m[1] ?? "");
    expect(keys.length).toBeGreaterThan(0);
    for (const key of keys) expect(key).toMatch(/^ACTIONS_/);
    expect(script).toContain('if (key === "ACTIONS_RUNTIME_TOKEN") core.setSecret(value);');
    expect(json(expose)).not.toContain("secrets.");
  });
});

describe("every workflow", () => {
  it.each(FILES)("%s passes no value into a run: through an expression", (name) => {
    for (const [, j] of jobs(name)) for (const run of runs(j)) expect(run).not.toContain("${{");
  });

  it.each(FILES)("%s never inherits secrets and persists no checkout credentials", (name) => {
    expect(jobs(name).filter(([, j]) => j["secrets"] === "inherit")).toEqual([]);
    const checkouts = jobs(name).flatMap(([, j]) =>
      steps(j).filter((s) => str(s["uses"]).startsWith("actions/checkout@")),
    );
    for (const s of checkouts) expect(asNode(s["with"])["persist-credentials"]).toBe(false);
  });

  it.each(FILES)(
    "%s gives secrets to single steps only, never to a whole job or workflow",
    (name) => {
      expect(json(doc(name)["env"])).not.toContain("secrets.");
      for (const [id, j] of jobs(name)) expect(json(j["env"]), id).not.toContain("secrets.");
    },
  );

  it("gives the leak terms to the scanning steps only", () => {
    expect(leakTermUsers("node-gate.yml")).toEqual(["check: keel-guard"]);
    expect(leakTermUsers("release.yml")).toEqual([
      "publish: leak scan of the tree, the tarballs and every commit message",
      "snapshot-publish: leak scan of the tree, the tarballs and the pull request's commit messages",
    ]);
    const secretSteps = jobs("node-gate.yml").flatMap(([, j]) =>
      steps(j).filter((s) => json(s).includes("secrets.")),
    );
    expect(secretSteps.map((s) => s["name"])).toEqual(["keel-guard"]);
  });

  it("pins every action by commit SHA with a version comment, one SHA per action", () => {
    const report = checkActionPins(
      FILES.map((name) => ({ path: `.github/workflows/${name}`, text: text(name) })),
      { requireVersionComment: true },
    );
    expect(report.findings).toEqual([]);
    expect(report.examined).toBeGreaterThan(10);
  });

  it("checks the checksum of every tool it downloads", () => {
    const all = FILES.flatMap((name) => jobs(name).flatMap(([, j]) => steps(j)));
    let downloads = 0;
    for (const run of all.map((s) => str(s["run"]))) {
      expect(run).not.toMatch(/\bwget\b|gh release download|Invoke-WebRequest|\bfetch\s+https?:/);
      const curls = count(run, /\bcurl\s/g);
      downloads += curls;
      expect(count(run, /sha256sum -c/g)).toBe(curls);
    }
    expect(downloads).toBeGreaterThan(0);
    const uv = all.filter((s) => str(s["uses"]).startsWith("astral-sh/setup-uv@"));
    expect(uv.length).toBeGreaterThan(0);
    for (const s of uv) expect(asNode(s["with"])["require-checksums"]).toBe(true);
  });
});

describe("renovate", () => {
  it("is reusable and, in keel, starts by hand only until it is armed", () => {
    expect(triggers("renovate.yml").toSorted(byText)).toEqual([
      "workflow_call",
      "workflow_dispatch",
    ]);
    const secrets = asNode(asNode(asNode(doc("renovate.yml")["on"])["workflow_call"])["secrets"]);
    expect(Object.keys(secrets)).toEqual(["RENOVATE_APP_CLIENT_ID", "RENOVATE_APP_PRIVATE_KEY"]);
  });

  it("falls back to each input's default on a run without inputs", () => {
    const declared = inputs("renovate.yml");
    expect(inputs("renovate.yml", "workflow_dispatch")).toEqual(
      expect.objectContaining(
        Object.fromEntries(
          Object.entries(declared).map(([k, v]) => [
            k,
            expect.objectContaining({ default: asNode(v)["default"] }),
          ]),
        ),
      ),
    );
    const renovate = job("renovate.yml", "renovate");
    const fallback = (input: string) =>
      `inputs.${input} || '${str(asNode(declared[input])["default"])}'`;
    expect(str(renovate["runs-on"])).toContain(fallback("runs-on"));
    const action = steps(renovate).find((s) =>
      str(s["uses"]).startsWith("renovatebot/github-action@"),
    );
    const env = asNode(action?.["env"]);
    expect(str(env["RENOVATE_GLOBAL_EXTENDS"])).toContain(fallback("global-extends"));
    expect(str(env["LOG_LEVEL"])).toContain(fallback("log-level"));
    expect(str(asNode(action?.["with"])["renovate-version"])).toMatch(
      /^\d+\.\d+\.\d+@sha256:[0-9a-f]{64}$/,
    );
  });

  it("scopes the App token to the listed repositories, and fails first while the App is missing", () => {
    const all = steps(job("renovate.yml", "renovate"));
    expect(all[0]?.["name"]).toBe("the App is configured");
    const token = all.find((s) => str(s["uses"]).startsWith("actions/create-github-app-token@"));
    expect(asNode(token?.["with"])).toMatchObject({
      owner: "${{ steps.repos.outputs.owner }}",
      repositories: "${{ steps.repos.outputs.names }}",
    });
  });
});

describe("release", () => {
  it("starts by hand only, and each action runs only its own jobs", () => {
    const on = asNode(doc("release.yml")["on"]);
    expect(Object.keys(on)).toEqual(["workflow_dispatch"]);
    for (const [id, action] of [
      ["version-pr", "version-pr"],
      ["publish", "publish"],
      ["snapshot-build", "snapshot"],
    ] as const)
      expect(str(releaseJob(id)["if"]), id).toBe(
        `github.event_name == 'workflow_dispatch' && inputs.action == '${action}'`,
      );
    expect(releaseJob("snapshot-publish")["needs"]).toBe("snapshot-build");
    expect(json(doc("release.yml"))).not.toContain("github.event.pull_request");
  });

  it("publishes only from the protected environment, never with pull-request code", () => {
    expect(doc("release.yml")["permissions"]).toEqual({});
    for (const [id, j] of jobs("release.yml")) {
      const publishes = runs(j).some((r) => /\bpublish\b/.test(r));
      const oidc = asNode(j["permissions"])["id-token"] === "write";
      const prCode = steps(j).some((s) => "ref" in asNode(s["with"]));
      if (publishes || oidc) {
        expect({ id, environment: j["environment"] }).toEqual({ id, environment: "release" });
        expect(prCode, id).toBe(false);
      }
      if (prCode) {
        // The job that runs pull-request code holds nothing worth stealing and writes no cache.
        expect({ id, environment: j["environment"], oidc }).toEqual({
          id,
          environment: undefined,
          oidc: false,
        });
        expect(json(j), id).not.toContain("secrets.");
        expect(asNode(j["permissions"])).toEqual({ contents: "read", "pull-requests": "read" });
        const node = steps(j).find((s) => str(s["uses"]).startsWith("actions/setup-node@"));
        expect(asNode(node?.["with"])).toMatchObject({ "package-manager-cache": false });
        expect(asNode(node?.["with"])).not.toHaveProperty("cache");
      }
    }
    expect(steps(releaseJob("snapshot-build")).some((s) => "ref" in asNode(s["with"]))).toBe(true);
    const changesets = steps(releaseJob("version-pr")).find((s) =>
      str(s["uses"]).startsWith("changesets/action@"),
    );
    expect(asNode(changesets?.["with"])).not.toHaveProperty("publish");
  });

  it.each(["publish", "snapshot-publish"])(
    "%s runs on main, scans the exact tarballs it publishes, and checks before it publishes",
    (id) => {
      const all = runs(releaseJob(id));
      expect(all[0]).toBe('test "${GITHUB_REF}" = refs/heads/main');
      const at = (re: RegExp) => all.findIndex((r) => re.test(r));
      const scan = at(
        /keel-guard --config release\/guard\.config\.ts \\\n\s+--tarballs "\$\{RUNNER_TEMP\}\/release\/packages"/,
      );
      const preflight = at(/provenance\.sh preflight/);
      const publish = at(/(changeset|pnpm) publish/);
      const verify = at(/provenance\.sh verify/);
      for (const index of [scan, preflight, publish, verify]) expect(index).toBeGreaterThan(0);
      expect([scan < publish, preflight < publish, publish < verify]).toEqual([true, true, true]);
      expect(all[publish]).toContain("${RUNNER_TEMP}/release");
      if (id === "publish") {
        // Every package is checked, a partial release included, with the release's tarballs over the fresh ones.
        const toolkit = at(
          /-r pack --pack-destination "\$\{checked\}"\n\s*find "\$\{RUNNER_TEMP\}\/release\/packages" [^\n]* cp [^\n]*\n\s*pnpm check:toolkit --packed-dir "\$\{checked\}"/,
        );
        expect(toolkit).toBeGreaterThan(0);
        expect(toolkit).toBeLessThan(publish);
      } else {
        const snapshot = at(/provenance\.sh snapshot-check/);
        expect(snapshot).toBeGreaterThan(0);
        expect(snapshot).toBeLessThan(publish);
      }
    },
  );

  it("calls only commands that the repository root or this package installs", () => {
    const bins = (dir: string): Set<string> => {
      const found = new Set<string>(Object.keys(asNode(manifest(`${dir}package.json`)["scripts"])));
      for (const dep of Object.keys(asNode(manifest(`${dir}package.json`)["devDependencies"]))) {
        const bin = manifest(`${dir}node_modules/${dep}/package.json`)["bin"];
        if (typeof bin === "string") found.add(dep.replace(/^@[^/]+\//, ""));
        else for (const name of Object.keys(asNode(bin))) found.add(name);
      }
      return found;
    };
    const atRoot = bins(root);
    const inPackage = bins(pkg);
    const name = str(manifest(`${pkg}package.json`)["name"]);
    const commands = jobs("release.yml")
      .flatMap(([, j]) => runs(j))
      .join("\n");
    const rootCalls = [...commands.matchAll(/^\s*pnpm (?:exec )?([a-z][\w:-]*)/gm)]
      .map((m) => m[1] ?? "")
      .filter((c) => !["install", "build", "publish", "exec"].includes(c));
    expect(rootCalls.length).toBeGreaterThan(0);
    for (const c of rootCalls) expect(atRoot, c).toContain(c);
    const filtered = [...commands.matchAll(/pnpm --filter (\S+) exec (\S+)/g)];
    expect(filtered.length).toBe(2);
    for (const [, filter, bin] of filtered) {
      expect(filter).toBe(name);
      expect(inPackage).toContain(bin);
    }
    expect(atRoot).toContain("build");
  });
});

describe("the README", () => {
  const readme = readFileSync(`${pkg}README.md`, "utf8");

  it("documents every input of every workflow", () => {
    for (const name of FILES) {
      const keys = Object.keys({ ...inputs(name), ...inputs(name, "workflow_dispatch") });
      for (const key of keys)
        expect(readme, `${name} ${key}`).toMatch(new RegExp(`^\\|[^\\n]*\`${key}\``, "m"));
    }
  });

  // A table row is `| keys | default | meaning |`: the default is `empty`, or the backticked values one per line.
  it.each([
    ["node-gate", "node-gate.yml"],
    ["uv-gate", "uv-gate.yml"],
    ["renovate", "renovate.yml"],
  ] as const)("states each %s default as the workflow declares it", (section, name) => {
    const body = readme.split(`### ${section}\n`)[1]?.split("\n### ")[0] ?? "";
    const rows = body.split("\n").filter((l) => l.startsWith("| `"));
    const declared = inputs(name);
    const seen = new Set<string>();
    for (const row of rows) {
      const [keys = "", value = ""] = row.split(" | ");
      const stated = value.trim().startsWith("empty")
        ? ""
        : [...value.matchAll(/`([^`]+)`/g)].map((m) => m[1]).join("\n");
      for (const key of [...keys.matchAll(/`([^`]+)`/g)].map((m) => m[1] ?? "")) {
        seen.add(key);
        const fallback = asNode(declared[key])["default"];
        expect(stated, `${section} ${key}`).toBe(
          typeof fallback === "string" ? fallback.trim() : String(fallback),
        );
      }
    }
    expect([...seen].toSorted(byText)).toEqual(Object.keys(declared).toSorted(byText));
  });

  it("names the tool versions the workflows pin", () => {
    expect(readme).toContain(`squawk ${checkEnv("squawk", "SQUAWK_VERSION")}`);
    expect(readme).toContain(`shellcheck ${checkEnv("shellcheck", "SHELLCHECK_VERSION")}`);
    const action = steps(job("renovate.yml", "renovate")).find((s) =>
      str(s["uses"]).startsWith("renovatebot/github-action@"),
    );
    const tag = str(asNode(action?.["with"])["renovate-version"]).split("@")[0] ?? "";
    expect(readme).toContain(`Renovate ${tag}`);
  });
});
