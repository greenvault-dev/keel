import { chmodSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { CONSUMER_CHECKS, type ConsumerCheckId, checkConsumer } from "../src/index.ts";
import {
  adoption,
  ciWorkflow,
  cleanRepo,
  compose,
  DIGEST_B,
  deployWorkflow,
  dockerfile,
  type Files,
  json,
  type Manager,
  npmLock,
  pnpmLock,
  pnpmWorkspace,
  rootManifest,
  S,
  SETTINGS_TEMPLATE_PATH,
  writeRepo,
} from "./repos.ts";

const disposers: (() => void)[] = [];
afterEach(() => {
  for (const dispose of disposers.splice(0)) dispose();
});

async function run(files: Files): Promise<string[]> {
  const repo = writeRepo(files);
  disposers.push(repo.dispose);
  const result = await checkConsumer(repo.root);
  if (!result.ok) throw new Error(`unexpected failure: ${result.error.message}`);
  return result.value.map((f) => `${f.check} ${f.where}`);
}

interface Case {
  readonly patch: Files;
  readonly expected: readonly string[];
}

const link = `link:../keel/packages/result`;

/** One pnpm and one npm repository per check, each with exactly the findings it must produce. */
const CASES: Record<ConsumerCheckId, Record<Manager, Case>> = {
  "no-local-links": {
    pnpm: {
      patch: {
        "package.json": rootManifest("pnpm", {
          dependencies: { [`${S}/result`]: link, zod: "catalog:" },
        }),
        "pnpm-workspace.yaml": pnpmWorkspace({ extra: `overrides:\n  "${S}/base": "${link}"` }),
        "pnpm-lock.yaml": pnpmLock(link),
      },
      expected: ["package.json", "pnpm-workspace.yaml overrides", "pnpm-lock.yaml"],
    },
    npm: {
      patch: {
        "package.json": rootManifest("npm", {
          dependencies: { [`${S}/result`]: "file:../keel/packages/result", zod: "4.6.7" },
        }),
        "package-lock.json": npmLock({ link: true, resolved: "../keel/packages/result" }),
      },
      expected: ["package.json", "package-lock.json"],
    },
  },
  "exact-pins": {
    pnpm: {
      patch: { "pnpm-workspace.yaml": pnpmWorkspace({ zod: "^4.6.7" }) },
      expected: ["package.json"],
    },
    npm: {
      patch: {
        "package.json": rootManifest("npm", {
          overrides: { "some-lib": { [`${S}/base`]: "1.0.1" } },
        }),
      },
      expected: ["package.json overrides"],
    },
  },
  "pnpm-settings": {
    pnpm: {
      patch: {
        "pnpm-workspace.yaml": pnpmWorkspace({ exclude: "@other/*", builds: "  esbuild: true" }),
      },
      expected: [
        "pnpm-workspace.yaml minimumReleaseAgeExclude",
        "pnpm-workspace.yaml allowBuilds.esbuild",
      ],
    },
    // The settings are pnpm's: an npm repository has no workspace file to hold them.
    npm: { patch: { ".npmrc": "min-release-age=1\n" }, expected: [] },
  },
  "node-pins": {
    pnpm: { patch: { Dockerfile: dockerfile("24.10.0") }, expected: ["Dockerfile:2"] },
    npm: {
      patch: { "package.json": rootManifest("npm", { engines: { node: ">=26" } }) },
      expected: ["package.json engines.node"],
    },
  },
  "action-pins": {
    pnpm: {
      patch: { ".github/workflows/ci.yml": ciWorkflow({ checkout: "v4" }) },
      expected: [".github/workflows/ci.yml:10"],
    },
    npm: {
      patch: { ".github/workflows/deploy.yml": deployWorkflow({ checkout: "b".repeat(40) }) },
      expected: [".github/workflows/ci.yml:10, .github/workflows/deploy.yml:7"],
    },
  },
  "image-pins": {
    pnpm: {
      patch: { "compose.yaml": "services:\n  db:\n    image: postgres:17\n" },
      expected: ["compose.yaml:3"],
    },
    npm: {
      patch: { ".github/workflows/ci.yml": ciWorkflow({ postgres: `postgres:17@${DIGEST_B}` }) },
      expected: ["compose.yaml:3, .github/workflows/ci.yml:8"],
    },
  },
  "deploy-preconditions": {
    pnpm: {
      patch: {
        ".github/workflows/deploy.yml": deployWorkflow({ on: "[push, workflow_dispatch]" }),
      },
      expected: [".github/workflows/deploy.yml"],
    },
    npm: {
      patch: {
        ".github/workflows/deploy.yml": deployWorkflow({
          buildIf: "github.ref == 'refs/heads/main'",
        }),
      },
      expected: [".github/workflows/deploy.yml jobs.build"],
    },
  },
  "adoption-file": {
    pnpm: {
      patch: {
        ".keel/adoption.json": adoption([
          { package: `${S}/result`, status: "adopted" },
          { package: `${S}/base`, status: "planned" },
        ]),
      },
      expected: [".keel/adoption.json"],
    },
    npm: {
      patch: {
        ".keel/adoption.json": adoption([
          { package: `${S}/result`, status: "adopted" },
          { package: `${S}/base`, status: "adopted" },
          { package: `${S}/log`, status: "declined" },
        ]),
      },
      expected: [".keel/adoption.json 2.reason"],
    },
  },
  "link-state": {
    pnpm: {
      patch: { ".keel/link-state.json": json({ keelDir: "/x", links: [] }) },
      expected: [".keel/link-state.json"],
    },
    npm: {
      patch: { ".keel/link-state.json": json({ keelDir: "/x", links: [] }) },
      expected: [".keel/link-state.json"],
    },
  },
};

describe("checkConsumer", () => {
  for (const manager of ["pnpm", "npm"] as const) {
    it(`passes the clean ${manager} repository`, async () => {
      expect(await run(cleanRepo(manager))).toEqual([]);
    });

    for (const check of CONSUMER_CHECKS) {
      it(`${check}: the ${manager} fixture gives its findings`, async () => {
        const c = CASES[check][manager];
        const expected = c.expected.map((where) => `${check} ${where}`);
        expect(await run({ ...cleanRepo(manager), ...c.patch })).toEqual(expected);
      });
    }
  }

  it("requires the adoption file", async () => {
    expect(await run({ ...cleanRepo("pnpm"), ".keel/adoption.json": undefined })).toEqual([
      "adoption-file .keel/adoption.json",
    ]);
  });

  it("fails an image pattern that matches nothing", async () => {
    const config = json({ pinnedImages: [{ pattern: "redis", files: ["compose.yaml"] }] });
    expect(await run({ ...cleanRepo("npm"), ".keel/check.json": config })).toEqual([
      "image-pins compose.yaml",
    ]);
  });

  it("requires node-gate on merge_group once k3s-publish is called", async () => {
    const ci = ciWorkflow().replace("on: [pull_request, merge_group]", "on: [pull_request]");
    expect(await run({ ...cleanRepo("pnpm"), ".github/workflows/ci.yml": ci })).toEqual([
      "deploy-preconditions .github/workflows",
    ]);
  });

  it("takes the scopes from .keel/check.json", async () => {
    const files = {
      ...cleanRepo("npm"),
      "apps/web/package.json": json({
        name: "web",
        dependencies: { "@acme/ui": "^2.0.0" },
        devDependencies: { [`${S}/base`]: "1.0.0" },
      }),
      ".keel/check.json": json({ scopes: [S, "@acme"] }),
    };
    expect(await run(files)).toEqual([
      "exact-pins apps/web/package.json",
      "adoption-file .keel/adoption.json",
    ]);
  });

  it("fails without a root package.json", async () => {
    const repo = writeRepo({ ...cleanRepo("pnpm"), "package.json": undefined });
    disposers.push(repo.dispose);
    const result = await checkConsumer(repo.root);
    expect(result.ok ? undefined : result.error.kind).toBe("missing_manifest");
  });

  it("fails on an invalid .keel/check.json", async () => {
    const repo = writeRepo({
      ...cleanRepo("pnpm"),
      ".keel/check.json": json({ scopes: ["no-at"] }),
    });
    disposers.push(repo.dispose);
    const result = await checkConsumer(repo.root);
    expect(result.ok ? undefined : result.error).toMatchObject({
      kind: "invalid_config",
      path: ".keel/check.json",
    });
  });
});

async function failure(files: Files, prepare?: (root: string) => void): Promise<unknown> {
  const repo = writeRepo(files);
  disposers.push(repo.dispose);
  prepare?.(repo.root);
  const result = await checkConsumer(repo.root);
  return result.ok ? result.value : result.error;
}

/** Makes a folder unlistable for one test, and listable again before the repository is removed. */
function lockDir(rel: string): (root: string) => void {
  return (root) => {
    chmodSync(join(root, rel), 0o000);
    disposers.unshift(() => chmodSync(join(root, rel), 0o755));
  };
}

describe("image-pins", () => {
  // The clean fixtures name the image as a service key, a password, a URL and an argument too;
  // they pass above. A reference without a digest still fails, tagged or bare.
  it("fails a bare image name after image: and FROM", async () => {
    const config = json({
      pinnedImages: [{ pattern: "postgres", files: ["compose.yaml", "db.Dockerfile"] }],
    });
    const files = {
      ...cleanRepo("pnpm"),
      "compose.yaml": compose("postgres"),
      "db.Dockerfile": "FROM postgres AS db\n",
      ".keel/check.json": config,
    };
    expect(await run(files)).toEqual(["image-pins compose.yaml:3", "image-pins db.Dockerfile:1"]);
  });

  it("fails a tagged name without a digest in an ARG default and a container:", async () => {
    const config = json({
      pinnedImages: [{ pattern: "postgres", files: ["db.Dockerfile", ".github/workflows/db.yml"] }],
    });
    const files = {
      ...cleanRepo("pnpm"),
      "db.Dockerfile": "ARG PG=postgres:17\nFROM ${PG}\n",
      ".github/workflows/db.yml": "on: push\njobs:\n  db:\n    container: postgres:17\n",
      ".keel/check.json": config,
    };
    expect(await run(files)).toEqual([
      "image-pins db.Dockerfile:1",
      "image-pins .github/workflows/db.yml:4",
    ]);
  });

  it("does not count the name used as a key, value, URL or argument", async () => {
    const files = {
      ...cleanRepo("npm"),
      "compose.yaml": compose().replace(/^ {4}image:.*\n/m, ""),
    };
    expect(await run(files)).toEqual(["image-pins compose.yaml"]);
  });
});

describe("node-pins", () => {
  it("takes only a full x.y.z Docker tag as a Node version", async () => {
    const files = {
      ...cleanRepo("npm"),
      ".node-version": undefined,
      Dockerfile: "FROM node:24-alpine\n",
    };
    expect(await run(files)).toEqual(["node-pins Dockerfile:1"]);
  });

  it("reads FROM <stage> as the stage, not as an image", async () => {
    const files = {
      ...cleanRepo("pnpm"),
      Dockerfile: "FROM node:24.11.0-slim AS node\nRUN true\nFROM node\n",
    };
    expect(await run(files)).toEqual([]);
  });
});

describe("aliases and resolutions", () => {
  it("holds an npm: alias of a scoped package to the rules of its target", async () => {
    const files = {
      ...cleanRepo("npm"),
      "package.json": rootManifest("npm", {
        dependencies: { [`${S}/result`]: "1.2.3", zod: "4.6.7", kr: `npm:${S}/cron@^1.0.0` },
      }),
    };
    expect(await run(files)).toEqual([
      "exact-pins package.json",
      "adoption-file .keel/adoption.json",
    ]);
  });

  it("reads the target of a resolutions path", async () => {
    const files = {
      ...cleanRepo("npm"),
      "package.json": rootManifest("npm", {
        resolutions: {
          [`**/${S}/result`]: "file:../keel/packages/result",
          [`some-lib/${S}/base`]: "2.0.0",
        },
      }),
    };
    expect(await run(files)).toEqual([
      "no-local-links package.json resolutions",
      "exact-pins package.json resolutions",
    ]);
  });
});

describe("pnpm-settings", () => {
  it("accepts a full delay for every scope only with the required age", async () => {
    const workspace = pnpmWorkspace().replace(
      /^minimumReleaseAgeExclude:\n.*$/m,
      "minimumReleaseAgeExclude: []",
    );
    const files = { ...cleanRepo("pnpm"), ".keel/check.json": json({ scopes: [S, "@acme"] }) };
    expect(await run({ ...files, "pnpm-workspace.yaml": workspace })).toEqual([]);
    for (const age of ["", "minimumReleaseAge: 1439"]) {
      expect(
        await run({
          ...files,
          "pnpm-workspace.yaml": workspace.replace("minimumReleaseAge: 1440", age),
        }),
      ).toEqual(["pnpm-settings pnpm-workspace.yaml minimumReleaseAge"]);
    }
  });

  it("fails a scalar that differs from the installed template", async () => {
    const files = { ...cleanRepo("pnpm"), "pnpm-workspace.yaml": pnpmWorkspace({ age: "60" }) };
    expect(await run(files)).toEqual(["pnpm-settings pnpm-workspace.yaml minimumReleaseAge"]);
  });

  it("fails a template key that is missing, and passes extra list and map entries", async () => {
    const workspace = pnpmWorkspace({
      builds: "  esbuild: true # bundler binary\n  sharp: false # not needed at runtime",
      extra: `minimumReleaseAgeExclude:\n  - "${S}/*"\n  - "@other/*"`,
    })
      .replace(/^minimumReleaseAgeExclude:\n.*\n/m, "")
      .replace("resolutionMode: highest\n", "");
    const files = { ...cleanRepo("pnpm"), "pnpm-workspace.yaml": workspace };
    expect(await run(files)).toEqual(["pnpm-settings pnpm-workspace.yaml resolutionMode"]);
  });

  it("fails an allowBuilds value that is not a boolean", async () => {
    const files = {
      ...cleanRepo("pnpm"),
      "pnpm-workspace.yaml": pnpmWorkspace({ builds: "  esbuild: maybe # undecided" }),
    };
    expect(await run(files)).toEqual(["pnpm-settings pnpm-workspace.yaml allowBuilds.esbuild"]);
  });

  it("names a missing dev-config instead of passing without a template", async () => {
    const files = { ...cleanRepo("pnpm"), [SETTINGS_TEMPLATE_PATH]: undefined };
    expect(await run(files)).toEqual(["pnpm-settings pnpm-workspace.yaml"]);
  });

  it("requires every scope from .keel/check.json in minimumReleaseAgeExclude", async () => {
    const files = { ...cleanRepo("pnpm"), ".keel/check.json": json({ scopes: [S, "@acme"] }) };
    expect(await run(files)).toEqual([
      "pnpm-settings pnpm-workspace.yaml minimumReleaseAgeExclude",
    ]);
  });
});

describe("files that cannot be judged", () => {
  it("returns unreadable for a YAML alias bomb instead of throwing", async () => {
    const lines = ["a: &a [x, x, x, x, x, x, x, x, x, x]"];
    for (const [i, name] of ["b", "c", "d", "e", "f"].entries()) {
      const prev = String.fromCharCode("a".charCodeAt(0) + i);
      lines.push(`${name}: &${name} [${Array(10).fill(`*${prev}`).join(", ")}]`);
    }
    const files = { ...cleanRepo("pnpm"), ".github/workflows/bomb.yml": `${lines.join("\n")}\n` };
    expect(await failure(files)).toMatchObject({
      kind: "unreadable",
      path: ".github/workflows/bomb.yml",
    });
  });

  // A file the process may not read is not a missing file. Root reads everything, so the case
  // needs an ordinary user.
  it.skipIf(process.getuid?.() === 0)(
    "returns unreadable for a manifest that exists but cannot be read",
    async () => {
      const files = {
        ...cleanRepo("npm"),
        "apps/web/package.json": json({ name: "web", dependencies: { [`${S}/base`]: "^1" } }),
      };
      const error = await failure(files, (root) =>
        chmodSync(join(root, "apps/web/package.json"), 0o000),
      );
      expect(error).toMatchObject({ kind: "unreadable", path: "apps/web/package.json" });
    },
  );

  it.skipIf(process.getuid?.() === 0)(
    "returns unreadable for a configuration that exists but cannot be read",
    async () => {
      const error = await failure(cleanRepo("pnpm"), (root) =>
        chmodSync(join(root, ".keel/check.json"), 0o000),
      );
      expect(error).toMatchObject({ kind: "unreadable", path: ".keel/check.json" });
    },
  );

  // A directory that cannot be listed is not an empty one: its workflows or packages were never read.
  it.skipIf(process.getuid?.() === 0)(
    "returns unreadable for a workflows folder that cannot be listed",
    async () => {
      const files = {
        ...cleanRepo("pnpm"),
        ".github/workflows/ci.yml": ciWorkflow({ checkout: "v4" }),
      };
      const error = await failure(files, lockDir(".github/workflows"));
      expect(error).toMatchObject({ kind: "unreadable", path: ".github/workflows" });
    },
  );

  it.skipIf(process.getuid?.() === 0)(
    "returns unreadable for a workspace folder that cannot be listed",
    async () => {
      const files = {
        ...cleanRepo("npm"),
        "apps/web/package.json": json({ name: "web", dependencies: { [`${S}/base`]: "^1" } }),
      };
      const error = await failure(files, lockDir("apps"));
      expect(error).toMatchObject({ kind: "unreadable", path: "apps" });
    },
  );
});

/** One importer of a pnpm lockfile that depends on log with this specifier and resolved version. */
const importer = (dir: string, specifier: string, version: string): string[] => [
  `  ${dir}:`,
  "    dependencies:",
  `      '${S}/log':`,
  `        specifier: '${specifier}'`,
  `        version: ${version}`,
];

describe("no-local-links in a pnpm lockfile", () => {
  it("finds a link in the lockfile's overrides and snapshots, not only in its importers", async () => {
    const target = "link:../keel/packages/contract-kit";
    const lock = [
      pnpmLock(),
      "overrides:",
      `  '${S}/contract-kit': ${target}`,
      "packages:",
      `  '${S}/log@0.0.0':`,
      "    resolution: {integrity: sha512-x}",
      `  '${S}/cron@file:../keel/packages/cron':`,
      "    resolution: {directory: ../keel/packages/cron, type: directory}",
      "snapshots:",
      `  '${S}/log@0.0.0':`,
      "    dependencies:",
      `      '${S}/contract-kit': ${target}`,
      "      other-lib: link:../other",
      "",
    ].join("\n");
    const repo = writeRepo({ ...cleanRepo("pnpm"), "pnpm-lock.yaml": lock });
    disposers.push(repo.dispose);
    const result = await checkConsumer(repo.root);
    expect(result.ok ? result.value.map((f) => f.message) : result.error.kind).toEqual([
      `lockfile overrides "${S}/contract-kit" points at "${target}"`,
      `snapshots "${S}/log@0.0.0" resolves ${S}/contract-kit to "${target}"`,
      `packages "${S}/cron@file:../keel/packages/cron" is a local link`,
    ]);
  });

  it("passes a workspace: dependency on a member inside the repository, never one outside it", async () => {
    const lock = [
      pnpmLock().trimEnd(),
      ...importer("packages/app", "workspace:*", "link:../log"),
      ...importer("packages/deep/app", "workspace:^", "link:../../log"),
      ...importer("tools/escape", "workspace:*", "link:../../../keel/packages/log"),
      ...importer("tools/absolute", "workspace:*", "link:/opt/keel/packages/log"),
      ...importer("tools/override", "1.2.3", "link:../../packages/log"),
      "",
    ].join("\n");
    const repo = writeRepo({ ...cleanRepo("pnpm"), "pnpm-lock.yaml": lock });
    disposers.push(repo.dispose);
    const result = await checkConsumer(repo.root);
    expect(
      result.ok
        ? result.value.filter((f) => f.check === "no-local-links").map((f) => f.message)
        : result.error.kind,
    ).toEqual([
      `importer "tools/escape" resolves ${S}/log to "link:../../../keel/packages/log"`,
      `importer "tools/absolute" resolves ${S}/log to "link:/opt/keel/packages/log"`,
      `importer "tools/override" resolves ${S}/log to "link:../../packages/log"`,
    ]);
  });
});

/** The findings of one check, as "where: message". */
async function messages(files: Files, check: ConsumerCheckId): Promise<string[]> {
  const repo = writeRepo(files);
  disposers.push(repo.dispose);
  const result = await checkConsumer(repo.root);
  if (!result.ok) throw new Error(`unexpected failure: ${result.error.message}`);
  return result.value.filter((f) => f.check === check).map((f) => `${f.where}: ${f.message}`);
}

describe("findings said once, with the right next step", () => {
  it("leads a local spec to the registry, and to a local one before a release", async () => {
    const files = {
      ...cleanRepo("npm"),
      "package.json": rootManifest("npm", {
        dependencies: { [`${S}/result`]: "file:../keel-result-0.0.0.tgz", zod: "4.0.0" },
      }),
    };
    expect(await messages(files, "no-local-links")).toEqual([
      `package.json: dependencies.${S}/result is "file:../keel-result-0.0.0.tgz"; install it from the registry (before a release, from a local one: "Trying packages before a release" in consumer-check's README)`,
    ]);
  });

  it("tells a declared but uninstalled dev-config from a missing dependency", async () => {
    const declared = {
      ...cleanRepo("pnpm"),
      "package.json": rootManifest("pnpm", { devDependencies: { [`${S}/dev-config`]: "1.0.0" } }),
      [SETTINGS_TEMPLATE_PATH]: undefined,
    };
    expect(await messages(declared, "pnpm-settings")).toEqual([
      `pnpm-workspace.yaml: ${S}/dev-config is a dependency but is not installed, so there is no pnpm-settings.yaml to compare with; run pnpm install, then keel-check`,
    ]);
    const missing = { ...cleanRepo("pnpm"), [SETTINGS_TEMPLATE_PATH]: undefined };
    expect(await messages(missing, "pnpm-settings")).toEqual([
      expect.stringContaining("add it as a dev dependency"),
    ]);
  });

  it("reports an unset minimumReleaseAgeExclude once", async () => {
    const workspace = pnpmWorkspace().replace(/^minimumReleaseAgeExclude:\n.*\n/m, "");
    expect(
      await messages({ ...cleanRepo("pnpm"), "pnpm-workspace.yaml": workspace }, "pnpm-settings"),
    ).toEqual([
      `pnpm-workspace.yaml minimumReleaseAgeExclude: want a list holding ["${S}/*"], got unset`,
    ]);
  });
});

describe("deploy-preconditions", () => {
  // k3s-publish is a reusable workflow: a call is a job's own uses:. A step's uses: runs an action.
  it("does not take a step that uses an action named k3s-publish for a call", async () => {
    const deploy = [
      "name: deploy",
      "on: [push, workflow_dispatch]",
      "jobs:",
      "  test:",
      "    if: github.ref == 'refs/heads/main'",
      "    runs-on: ubuntu-24.04",
      "    steps:",
      `      - uses: actions/checkout@${"a".repeat(40)}`,
      "  publish:",
      "    needs: [test]",
      "    runs-on: ubuntu-24.04",
      "    steps:",
      `      - uses: example/platform/.github/actions/k3s-publish@${"a".repeat(40)}`,
      "",
    ].join("\n");
    expect(await run({ ...cleanRepo("pnpm"), ".github/workflows/deploy.yml": deploy })).toEqual([]);
    const local = deployWorkflow({ on: "[push, workflow_dispatch]" }).replace(
      /uses: example\/platform\/.*$/m,
      "uses: ./.github/workflows/k3s-publish.yml",
    );
    expect(await run({ ...cleanRepo("pnpm"), ".github/workflows/deploy.yml": local })).toEqual([
      "deploy-preconditions .github/workflows/deploy.yml",
    ]);
  });
});
