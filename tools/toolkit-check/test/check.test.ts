// Core rules outside the per-check fixtures: anti-vacuity, workspaces that cannot be judged, the planted
// offenders, import reading, floors and the vocabulary schemas.
import { mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { InvariantError } from "@keel-kit/result";
import { afterEach, describe, expect, it } from "vitest";
import { checkToolkit } from "../src/check.ts";
import { frontMatter, pendingChangesets } from "../src/checks/changesets.ts";
import { checkLayering, layeringJudge, platformJudge } from "../src/checks/code.ts";
import { floorsOf, runsTestCommand } from "../src/checks/workflows.ts";
import { createContext, scanImports } from "../src/context.ts";
import { type ImportRef, importsOf } from "../src/imports.ts";
import {
  type KeelManifest,
  keelManifestSchema,
  keelMapSchema,
  type MapDependency,
  TOOLKIT_CHECKS,
  type ToolkitCheckId,
} from "../src/vocabulary.ts";
import { loadWorkspace } from "../src/workspace.ts";
import {
  cleanUp,
  fixedRegistry,
  fixtureWorkspace,
  packFolder,
  packWorkspace,
  scratch,
} from "./workspaces.ts";

afterEach(cleanUp);

const options = (packedDir: string) => ({ base: "HEAD", packedDir, registry: fixedRegistry() });

describe("anti-vacuity", () => {
  it("a workspace with no packages and no workflows is a finding for every check that saw nothing", async () => {
    const root = fixtureWorkspace();
    for (const name of readdirSync(join(root, "packages")))
      rmSync(join(root, "packages", name, "package.json"));
    rmSync(join(root, ".github"), { recursive: true });
    const result = await checkToolkit(root, options(scratch("empty")));
    if (!result.ok) throw new Error(result.error.message);
    const vacuous = result.value.findings
      .filter((f) => f.message.startsWith("examined nothing"))
      .map((f) => f.check)
      .toSorted();
    expect(vacuous).toEqual(
      [
        "action-pins",
        "api-diff",
        "catalog-only",
        "changeset-present",
        "engines-floor",
        "fake-owner",
        "files",
        "manifest",
        "packed-exports",
        "peer-foundation",
        "platform",
        "readme-sections",
        "source-condition",
        "testing-subpath",
      ].toSorted(),
    );
  });

  it("an import rule that has gone blind fails the run instead of passing it", () => {
    const loaded = loadWorkspace(fixtureWorkspace());
    if (!loaded.ok) throw new Error(loaded.error.message);
    const ctx = createContext(loaded.value);
    const pkg = loaded.value.packages[0];
    if (pkg === undefined) throw new Error("no package");
    expect(() =>
      scanImports({
        ctx,
        check: "layering",
        pkg,
        files: [],
        judge: () => undefined,
        plant: { file: { path: "plant/x.ts", text: 'import "x";\n' }, judge: () => undefined },
      }),
    ).toThrow(InvariantError);
  });

  it("the layering rule counts what it judged", () => {
    const loaded = loadWorkspace(fixtureWorkspace());
    if (!loaded.ok) throw new Error(loaded.error.message);
    const ctx = createContext(loaded.value);
    checkLayering(ctx);
    expect(ctx.report(["layering"]).examined.layering).toBeGreaterThan(3);
  });

  it("a source that does not parse is a finding, never a clean scan", async () => {
    const root = fixtureWorkspace();
    writeFileSync(join(root, "packages/checker/src/bin.ts"), "import {\n");
    const result = await checkToolkit(root, {
      ...options(scratch("p")),
      checks: ["source-condition", "platform"],
    });
    const brief = result.ok ? result.value.findings.map((f) => `${f.check} ${f.where}`) : [];
    expect(brief).toContain("source-condition packages/checker/src/bin.ts:2");
    expect(brief).toContain("platform packages/checker");
  });
});

describe("a workspace that cannot be judged", () => {
  it("has no pnpm-workspace.yaml", async () => {
    const result = await checkToolkit(scratch("bare"), options(scratch("p")));
    expect(!result.ok && result.error.kind).toBe("not_workspace");
  });

  it("has an invalid keel-map.json", async () => {
    const root = fixtureWorkspace();
    writeFileSync(join(root, "keel-map.json"), '[{ "name": "x" }]\n');
    const result = await checkToolkit(root, options(scratch("p")));
    expect(!result.ok && result.error.kind).toBe("invalid");
    expect(!result.ok && result.error.kind === "invalid" && result.error.path).toBe(
      "keel-map.json",
    );
  });

  it("has no publisher file", async () => {
    const root = fixtureWorkspace();
    rmSync(join(root, "packages/dev-config/keel.json"));
    const result = await checkToolkit(root, options(scratch("p")));
    expect(!result.ok && result.error.kind).toBe("unreadable");
  });
});

describe("the checks option", () => {
  it("runs only the named checks", async () => {
    const result = await checkToolkit(fixtureWorkspace(), {
      ...options(scratch("p")),
      checks: ["cycles", "waves"],
    });
    expect(result.ok && Object.keys(result.value.examined).toSorted()).toEqual(["cycles", "waves"]);
  });
});

describe("publisher: keel.json holds a name and a plain https repository URL", () => {
  const good = {
    scope: "@fixture",
    author: "Fixture",
    repository: "https://example.com/fixture/repo",
  };
  const bad: readonly (readonly [string, Record<string, string>])[] = [
    ["no author or repository", { scope: "@fixture" }],
    ["a blank author", { ...good, author: "   " }],
    ["a trailing slash", { ...good, repository: "https://example.com/fixture/repo/" }],
    ["plain http", { ...good, repository: "http://example.com/fixture/repo" }],
    ["a .git suffix", { ...good, repository: "https://example.com/fixture/repo.git" }],
    ["a query", { ...good, repository: "https://example.com/fixture/repo?x=1" }],
    ["a fragment", { ...good, repository: "https://example.com/fixture/repo#main" }],
    ["an empty path segment", { ...good, repository: "https://example.com//repo" }],
    ["a scope that is no npm scope", { ...good, scope: "fixture" }],
  ];
  for (const [label, publisher] of bad) {
    it(`refuses ${label}`, async () => {
      const root = fixtureWorkspace();
      writeFileSync(join(root, "packages/dev-config/keel.json"), JSON.stringify(publisher));
      const result = await checkToolkit(root, { ...options(scratch("p")), checks: ["publisher"] });
      expect(result.ok && result.value.findings.map((f) => f.where)).toContain(
        "packages/dev-config/keel.json",
      );
    });
  }
});

describe("packed-exports: publishConfig.exports", () => {
  it("names the subpath missing from publishConfig.exports", async () => {
    const root = fixtureWorkspace();
    const path = join(root, "packages/base/package.json");
    const manifest: unknown = JSON.parse(readFileSync(path, "utf8"));
    if (typeof manifest !== "object" || manifest === null) throw new Error("no manifest");
    const publishConfig: unknown = Reflect.get(manifest, "publishConfig");
    const exportsMap: unknown =
      typeof publishConfig === "object" && publishConfig !== null
        ? Reflect.get(publishConfig, "exports")
        : undefined;
    if (typeof exportsMap !== "object" || exportsMap === null) throw new Error("no exports");
    Reflect.deleteProperty(exportsMap, "./node");
    writeFileSync(path, JSON.stringify(manifest));
    const result = await checkToolkit(root, {
      ...options(packWorkspace(root)),
      checks: ["packed-exports"],
    });
    const messages = result.ok ? result.value.findings.map((f) => f.message) : [];
    expect(messages[0]).toMatch(
      /^\.\/node is missing from publishConfig\.exports: add it as \{"types":"\.\/dist\/node\.d\.ts","default":"\.\/dist\/node\.js"\} \(/,
    );
    // pnpm packs publishConfig.exports, so ./node is missing from the tarball's manifest too: no target to check,
    // and the static comparison is what catches it.
    expect(messages).toHaveLength(1);
  });
});

/** Applies `change` to the parsed JSON file at `path` under `root` and writes it back. */
function editJson(
  root: string,
  path: string,
  change: (json: Record<string, unknown>) => void,
): void {
  const parsed: unknown = JSON.parse(readFileSync(join(root, path), "utf8"));
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed))
    throw new Error(`${path} is not an object`);
  const json = { ...parsed };
  change(json);
  writeFileSync(join(root, path), JSON.stringify(json, null, 2));
}

async function findings(
  root: string,
  checks: readonly ToolkitCheckId[],
  packedDir: string = scratch("p"),
): Promise<string[]> {
  const result = await checkToolkit(root, { ...options(packedDir), checks });
  if (!result.ok) throw new Error(result.error.message);
  return result.value.findings.map((f) => `${f.check} ${f.where}: ${f.message}`);
}

describe("fake-owner", () => {
  it("a runtime package that re-exports an owner's fake at ./testing/<seam> is a finding", async () => {
    const root = fixtureWorkspace({ before: "fake-owner-reexport" });
    editJson(root, "packages/checker/package.json", (json) => {
      json["keel"] = { layer: "adapter", platforms: { ".": "node", "./testing/clock": "node" } };
    });
    expect(await findings(root, ["fake-owner"])).toEqual([
      "fake-owner packages/checker/src/testing/clock.ts: re-exports the fake of the seam clock, which base owns; only a tooling kit re-exports a fake, others import it from base's ./testing/clock",
    ]);
  });

  it("a seam declared by two packages is a finding", async () => {
    const root = fixtureWorkspace();
    editJson(root, "packages/result/package.json", (json) => {
      json["keel"] = {
        layer: "foundation",
        platforms: { ".": "neutral" },
        seams: ["clock"],
        fixedGroup: "foundation",
      };
    });
    expect(await findings(root, ["fake-owner"])).toEqual([
      "fake-owner packages/result/package.json: the seam clock is also declared by base",
    ]);
  });

  for (const name of ["fakeClock", "FakeClock", "createClockFake"])
    it(`a non-owner declaring ${name} anywhere in its sources is a finding`, async () => {
      const root = fixtureWorkspace();
      mkdirSync(join(root, "packages/result/src/testing/fakes"), { recursive: true });
      writeFileSync(
        join(root, "packages/result/src/testing/fakes/time.ts"),
        `export const other = 1;\nexport function ${name}(): number {\n  return 0;\n}\n`,
      );
      expect(await findings(root, ["fake-owner"])).toEqual([
        `fake-owner packages/result/src/testing/fakes/time.ts:2: declares ${name}, a fake of the seam clock, which base owns; import it from base's ./testing/clock`,
      ]);
    });
});

describe("unresolved subpaths are findings, never skipped", () => {
  it("a bin outside dist cannot be judged by platform", async () => {
    const root = fixtureWorkspace();
    editJson(root, "packages/checker/package.json", (json) => {
      json["bin"] = { "fixture-check": "./bin/check.js" };
    });
    expect(await findings(root, ["platform"])).toEqual([
      "platform packages/checker/package.json: bin:fixture-check the bin target ./bin/check.js is not under dist, so its imports cannot be judged against its platform",
    ]);
  });

  it("a pattern export maps each matching source to its own subpath", async () => {
    const root = fixtureWorkspace();
    writeFileSync(
      join(root, "packages/result/src/extra.ts"),
      'import { readFileSync } from "node:fs";\nexport const x: typeof readFileSync = readFileSync;\n',
    );
    editJson(root, "packages/result/package.json", (json) => {
      const entry = { "keel-source": "./src/*.ts", types: "./dist/*.d.ts", default: "./dist/*.js" };
      const main = {
        "keel-source": "./src/index.ts",
        types: "./dist/index.d.ts",
        default: "./dist/index.js",
      };
      json["exports"] = { ".": main, "./*": entry };
      json["publishConfig"] = {
        exports: {
          ".": { types: main.types, default: main.default },
          "./*": { types: entry.types, default: entry.default },
        },
      };
      json["keel"] = {
        layer: "foundation",
        platforms: { ".": "neutral", "./*": "neutral" },
        fixedGroup: "foundation",
      };
    });
    expect(await findings(root, ["platform", "source-condition"])).toEqual([
      'platform packages/result/src/extra.ts:1: a neutral subpath imports the Node module node:fs (the entry of "./extra")',
    ]);
  });

  it("a pattern export that matches no source is a finding", async () => {
    const root = fixtureWorkspace();
    editJson(root, "packages/result/package.json", (json) => {
      json["exports"] = {
        ".": { "keel-source": "./src/index.ts" },
        "./x/*": { "keel-source": "./src/x/*.ts" },
      };
    });
    const found = await findings(root, ["source-condition"]);
    expect(found).toEqual([
      'source-condition packages/result/package.json: exports["./x/*"]: the keel-source pattern ./src/x/*.ts matches no source',
    ]);
  });
});

describe("tarball checks report what they could not read", () => {
  it("files alone reports a missing tarball", async () => {
    const root = fixtureWorkspace();
    const packed = packWorkspace(root);
    for (const name of readdirSync(packed))
      if (name.startsWith("fixture-result-")) rmSync(join(packed, name));
    expect(await findings(root, ["files"], packed)).toEqual([
      "files packages/result/package.json: no tarball of @fixture/result in the packed directory",
    ]);
  });

  it("files alone reports a tarball it cannot read", async () => {
    const root = fixtureWorkspace();
    const packed = packWorkspace(root);
    writeFileSync(join(packed, "broken.tgz"), "not a tarball");
    const found = await findings(root, ["files"], packed);
    expect(found.filter((f) => f.startsWith("files broken.tgz:"))).toHaveLength(1);
    expect(found).toHaveLength(1);
  });

  it("files alone reports a packed directory that does not exist", async () => {
    const root = fixtureWorkspace();
    const missing = join(scratch("p"), "gone");
    const found = await findings(root, ["files"], missing);
    expect(found[0]).toBe(`files ${missing}: the packed-tarball directory does not exist`);
  });
});

describe("changesets", () => {
  it("an empty changeset releases nothing and is not malformed", () => {
    expect(frontMatter("---\n---\n\n")).toBeNull();
    expect(frontMatter("---\r\n---\r\n")).toBeNull();
    expect(frontMatter("---\n\n---\n")).toBeNull();
    expect(frontMatter('---\n"@fixture/result": patch\n---\n\nBody.\n')).toEqual({
      "@fixture/result": "patch",
    });
    expect(frontMatter("no front matter\n")).toBeUndefined();
  });

  it("pendingChangesets accepts the file changeset --empty writes", () => {
    const root = scratch("changesets");
    mkdirSync(join(root, ".changeset"));
    writeFileSync(join(root, ".changeset/empty-one.md"), "---\n---\n\n");
    writeFileSync(join(root, ".changeset/bad.md"), "---\nfoo: huge\n---\n");
    const pending = pendingChangesets(root);
    expect(pending.malformed).toEqual([".changeset/bad.md"]);
    expect([...pending.named.keys()]).toEqual([]);
  });
});

describe("importsOf", () => {
  it("reads every import form, type-only ones marked", () => {
    const text = [
      'import type { A } from "type-only";',
      'import { type B } from "type-specifiers";',
      'import { c } from "value";',
      'export * from "star";',
      'export type { D } from "type-reexport";',
      'const e = await import("dynamic");',
      'const f = require("required");',
      'type G = import("import-type").G;',
      'import h = require("import-equals");',
    ].join("\n");
    const refs = importsOf({ path: "a.ts", text });
    expect(refs.ok && refs.value.map((r) => `${r.specifier}:${r.line}:${r.typeOnly}`)).toEqual([
      "type-only:1:true",
      "type-specifiers:2:true",
      "value:3:false",
      "star:4:false",
      "type-reexport:5:true",
      "dynamic:6:false",
      "required:7:false",
      "import-type:8:true",
      "import-equals:9:false",
    ]);
  });

  it("a file that does not parse is a guards parse failure", () => {
    const refs = importsOf({ path: "bad.ts", text: "import {\n" });
    expect(!refs.ok && refs.error.kind).toBe("parse");
  });
});

const nameOf = (s: string): string | undefined =>
  s.startsWith("@k/") ? s.slice(3).split("/")[0] : undefined;
const ref = (specifier: string): ImportRef => ({
  specifier,
  line: 1,
  typeOnly: false,
  reexport: false,
});

describe("judges", () => {
  it("layering refuses a higher layer and tooling, and accepts its own layer", () => {
    const layers = { a: "adapter", c: "core", t: "tooling" } as const;
    const judge = layeringJudge({
      own: "core",
      nameOf,
      layerOf: (n) => (n === "a" || n === "c" || n === "t" ? layers[n] : undefined),
    });
    expect(judge(ref("@k/a"), "x.ts")).toMatch(/above this package's layer/);
    expect(judge(ref("@k/t"), "x.ts")).toMatch(/tooling package/);
    expect(judge(ref("@k/u"), "x.ts")).toMatch(/neither a workspace package/);
    expect(judge(ref("@k/c"), "x.ts")).toBeUndefined();
  });

  it("platform refuses Node modules outside node and a mismatched subpath", () => {
    const judge = platformJudge({
      platform: "browser",
      nameOf,
      targetOf: (_, subpath) =>
        subpath === "./node" ? "node" : subpath === "./gone" ? "unexported" : "neutral",
      subpathOf: (s) => (s.split("/").length > 2 ? `./${s.split("/").slice(2).join("/")}` : "."),
    });
    expect(judge(ref("fs"), "x.ts")).toMatch(/Node module fs/);
    expect(judge(ref("@k/b/node"), "x.ts")).toMatch(/which is node/);
    expect(judge(ref("@k/b/gone"), "x.ts")).toMatch(/does not export/);
    expect(judge(ref("@k/b"), "x.ts")).toBeUndefined();
    expect(judge(ref("react"), "x.ts")).toBeUndefined();
  });
});

describe("floorsOf", () => {
  it("takes the lower bound of each alternative", () => {
    expect(floorsOf(">=22.18.0")).toEqual({ floors: ["22.18.0"] });
    expect(floorsOf("^22.18.0 || >=24.11.0")).toEqual({ floors: ["22.18.0", "24.11.0"] });
  });

  it("refuses a floor no CI leg can match", () => {
    expect(floorsOf(">=22")).toHaveProperty("error");
    expect(floorsOf("*")).toHaveProperty("error");
  });

  it("a node matrix gives each of its versions a CI leg", async () => {
    const root = fixtureWorkspace({ before: "engines-floor" });
    writeFileSync(
      join(root, ".github/workflows/floor.yml"),
      [
        "on: push",
        "jobs:",
        "  floor:",
        "    runs-on: ubuntu-24.04",
        "    strategy:",
        "      matrix:",
        "        node: [22.18.0, 24.11.0]",
        "    env:",
        "      pnpm_config_node_version: ${{ matrix.node }}",
        "    steps:",
        "      - run: pnpm test",
        "",
      ].join("\n"),
    );
    expect(await findings(root, ["engines-floor"])).toEqual([]);
  });
});

describe("vocabulary", () => {
  it("keelManifestSchema takes the declared shape and refuses unknown keys and values", () => {
    const good: KeelManifest = {
      layer: "core",
      platforms: { ".": "neutral", "./node": "node" },
      seams: ["clock"],
    };
    expect(keelManifestSchema.safeParse(good).success).toBe(true);
    expect(keelManifestSchema.safeParse({ ...good, layer: "app" }).success).toBe(false);
    expect(keelManifestSchema.safeParse({ ...good, platforms: { ".": "deno" } }).success).toBe(
      false,
    );
    expect(keelManifestSchema.safeParse({ ...good, extra: 1 }).success).toBe(false);
    expect(keelManifestSchema.safeParse({ ...good, seams: ["Clock"] }).success).toBe(false);
  });

  it("orders half waves between adjacent releases and refuses finer fractions", async () => {
    const root = fixtureWorkspace();
    const path = join(root, "keel-map.json");
    const map = keelMapSchema.parse(JSON.parse(readFileSync(path, "utf8")));
    const withWave = (wave: number) =>
      map.map((entry) => {
        if (entry.name === "base") return { ...entry, wave };
        if (entry.name === "later") return { ...entry, wave: 7 };
        return entry;
      });
    expect(keelMapSchema.safeParse(withWave(7.25)).success).toBe(false);
    writeFileSync(path, JSON.stringify(withWave(7.5)));
    const result = await checkToolkit(root, { ...options(scratch("p")), checks: ["waves"] });
    expect(result.ok && result.value.findings.map((f) => f.message)).toEqual([
      expect.stringContaining("later (wave 7) depends on base (wave 7.5)"),
    ]);
  });

  it("keelMapSchema refuses an edge with dev: false", () => {
    const entry = {
      name: "a",
      domain: "d",
      layer: "core",
      purpose: "",
      wave: 1,
      home: "keel",
      dependsOn: [],
    };
    expect(keelMapSchema.safeParse([entry]).success).toBe(true);
    expect(
      keelMapSchema.safeParse([{ ...entry, dependsOn: [{ name: "b", dev: false }] }]).success,
    ).toBe(false);
  });

  it("types close the sets", () => {
    // @ts-expect-error: a layer outside LAYERS
    const bad: KeelManifest = { layer: "app", platforms: {} };
    // @ts-expect-error: dev is true or absent
    const edge: MapDependency = { name: "b", dev: false };
    expect([bad.layer, edge.name, TOOLKIT_CHECKS.length]).toEqual(["app", "b", 21]);
  });
});

/** Sets `only` on the map edge from `from` to `to`, keeping the file's two-space layout. */
function limitEdge(root: string, from: string, to: string, only: string): void {
  const path = join(root, "keel-map.json");
  const map = keelMapSchema.parse(JSON.parse(readFileSync(path, "utf8")));
  const next = map.map((e) =>
    e.name !== from
      ? e
      : { ...e, dependsOn: e.dependsOn.map((d) => (d.name === to ? { ...d, only } : d)) },
  );
  writeFileSync(path, `${JSON.stringify(next, null, 2)}\n`);
}

describe("map-deps holds an edge's only to the imports", () => {
  it("a dependency limited to the package's own ./testing may not be reached from another subpath", async () => {
    const root = fixtureWorkspace();
    limitEdge(root, "base", "result", "./testing");
    expect(await findings(root, ["map-deps"])).toEqual([
      'map-deps packages/base/src/index.ts:1: ".", "./node" reach this file, which imports @fixture/result; keel-map.json limits result to "./testing" for base, so an application that loads only ".", "./node" need not install it',
    ]);
  });

  it("an only naming a subpath neither package exports is a finding", async () => {
    const root = fixtureWorkspace();
    limitEdge(root, "base", "result", "./testng");
    expect(await findings(root, ["map-deps"])).toEqual([
      'map-deps keel-map.json:21: base limits result to "./testng", but ./testng is a subpath neither base nor result exports',
    ]);
  });

  it("an only naming the dependency's subpaths limits which of them may be imported", async () => {
    const root = fixtureWorkspace({ before: "map-deps-optional-only" });
    writeFileSync(
      join(root, "packages/checker/src/index.ts"),
      'import "@fixture/base/testing";\nimport "@fixture/base";\nexport const check = (): boolean => true;\n',
    );
    expect(await findings(root, ["map-deps"])).toEqual([
      `map-deps packages/checker/src/index.ts:2: imports @fixture/base, but keel-map.json limits checker's edge to base to "./testing"`,
    ]);
  });
});

describe("platform names the one import that crosses into another platform", () => {
  it("a neutral root re-exporting the node entry is one finding at the import", async () => {
    const root = fixtureWorkspace();
    const index = join(root, "packages/base/src/index.ts");
    writeFileSync(index, `${readFileSync(index, "utf8")}export { read } from "./node.ts";\n`);
    expect(await findings(root, ["platform"])).toEqual([
      'platform packages/base/src/index.ts:10: the neutral subpaths ".", "./testing", "./testing/clock" reach this file, which imports ./node.ts, which is src/node.ts, the entry of the node subpath ./node; move the code they share into a file every one of them may import',
    ]);
  });

  it("an export with no platform is reported once, not as a lint override entry", async () => {
    const root = fixtureWorkspace();
    editJson(root, "packages/base/package.json", (json) => {
      json["keel"] = {
        layer: "foundation",
        platforms: { ".": "neutral", "./node": "node", "./testing/clock": "neutral" },
        seams: ["clock"],
        fixedGroup: "foundation",
      };
    });
    expect(await findings(root, ["platform"])).toEqual([
      "platform packages/base/package.json: keel.platforms has no platform for the export ./testing",
    ]);
  });

  it("a bin's entry missing from the override is named as a bin", async () => {
    const root = fixtureWorkspace();
    writeFileSync(join(root, "packages/base/src/cli.ts"), 'import "node:fs";\n');
    editJson(root, "packages/base/package.json", (json) => {
      json["bin"] = { "fixture-cli": "./dist/cli.js" };
    });
    expect(await findings(root, ["platform"])).toEqual([
      "platform packages/base/.oxlintrc.json: src/cli.ts is the entry of the bin fixture-cli, which runs on node, but is missing from the override's files",
    ]);
  });
});

/** Gives result a pattern export ./utils/* whose default target sits in another folder than its types. */
function withUtils(root: string): void {
  mkdirSync(join(root, "packages/result/src/utils"), { recursive: true });
  writeFileSync(join(root, "packages/result/src/utils/a.ts"), "export const a = 1;\n");
  editJson(root, "packages/result/package.json", (json) => {
    const main = {
      "keel-source": "./src/index.ts",
      types: "./dist/index.d.ts",
      default: "./dist/index.js",
    };
    const utils = {
      "keel-source": "./src/utils/*.ts",
      types: "./dist/utils/*.d.ts",
      default: "./dist/lib/*.js",
    };
    json["exports"] = { ".": main, "./utils/*": utils };
    json["publishConfig"] = {
      exports: {
        ".": { types: main.types, default: main.default },
        "./utils/*": { types: utils.types, default: utils.default },
      },
    };
  });
}

describe("packed-exports reads pattern targets and says when nothing was built", () => {
  it("a pattern target that matches nothing, or misses a source, is a finding", async () => {
    const root = fixtureWorkspace();
    withUtils(root);
    const packed = packWorkspace(root);
    writeFileSync(join(root, "packages/result/src/utils/b.ts"), "export const b = 1;\n");
    expect(await findings(root, ["packed-exports"], packed)).toEqual([
      "packed-exports packages/result (packed): ./utils/b points at ./dist/utils/b.d.ts, which is not in the tarball though src/utils/b.ts exists",
      "packed-exports packages/result (packed): ./utils/* points at ./dist/lib/*.js, which matches nothing in the tarball",
    ]);
  });

  it("a package packed before its build is one finding per check, naming the cause", async () => {
    const root = fixtureWorkspace();
    const packed = packWorkspace(root);
    packFolder(join(root, "packages/result"), packed, { built: false });
    const notBuilt =
      "the tarball holds nothing from dist: @fixture/result is not built; run the build (pnpm build) before pnpm check:toolkit";
    expect(await findings(root, ["packed-exports", "files"], packed)).toEqual([
      `packed-exports packages/result (packed): ${notBuilt}`,
      `files packages/result (packed): ${notBuilt}`,
    ]);
  });

  it("a source map into a deleted source is reported as stale dist output", async () => {
    const root = fixtureWorkspace();
    const packed = packWorkspace(root);
    packFolder(join(root, "packages/result"), packed, { stale: ["gone.ts"] });
    expect(await findings(root, ["files"], packed)).toEqual([
      "files packages/result (packed): dist/gone.d.ts.map maps to ../src/gone.ts, which no longer exists: dist holds stale output of a removed source; delete dist and rebuild",
    ]);
  });
});

describe("packed-exports holds the imports of the packed declarations to the manifest", () => {
  it("an import that is no dependency or peer, and a peer that ships no types without its @types, are findings", async () => {
    const root = fixtureWorkspace();
    writeFileSync(
      join(root, "packages/result/src/db.ts"),
      [
        'import type { Pool } from "untyped-db";',
        'import type { Row } from "@other/rows/sub";',
        'import type { Typed } from "typed-db";',
        'import { readFileSync } from "node:fs";',
        'import type { failure } from "@fixture/result";',
        "export type P = [Pool, Row, Typed, typeof readFileSync, typeof failure];",
        "",
      ].join("\n"),
    );
    // Installed at the workspace root: one module without declarations, one with them.
    const modules = join(root, "node_modules");
    mkdirSync(join(modules, "untyped-db"), { recursive: true });
    writeFileSync(
      join(modules, "untyped-db/package.json"),
      '{ "name": "untyped-db", "exports": { ".": { "import": "./esm/db.js" } } }',
    );
    mkdirSync(join(modules, "untyped-db/esm"));
    writeFileSync(join(modules, "untyped-db/esm/db.js"), "export class Pool {}");
    mkdirSync(join(modules, "typed-db"), { recursive: true });
    writeFileSync(
      join(modules, "typed-db/package.json"),
      '{ "name": "typed-db", "exports": { ".": { "types": "./index.d.ts" } } }',
    );
    editJson(root, "packages/result/package.json", (json) => {
      json["peerDependencies"] = {
        zod: "catalog:peers",
        "untyped-db": "^1.0.0",
        "typed-db": "^1.0.0",
      };
    });
    expect(await findings(root, ["packed-exports"], packWorkspace(root))).toEqual([
      "packed-exports packages/result (packed): dist/db.d.ts imports untyped-db, and untyped-db ships no declarations; list @types/untyped-db as a peer, or a consumer's tsc stops with TS7016",
      "packed-exports packages/result (packed): dist/db.d.ts imports @other/rows/sub, but @other/rows is not among the dependencies or peers, so a consumer's tsc cannot resolve it",
    ]);
    // TypeScript also resolves a declaration next to the exported JavaScript, without a types field.
    writeFileSync(join(modules, "untyped-db/esm/db.d.ts"), "export declare class Pool {}");
    expect(await findings(root, ["packed-exports"], packWorkspace(root))).toEqual([
      "packed-exports packages/result (packed): dist/db.d.ts imports @other/rows/sub, but @other/rows is not among the dependencies or peers, so a consumer's tsc cannot resolve it",
    ]);
    // A different entry still needs its own declaration or the @types package.
    writeFileSync(join(modules, "untyped-db/package.json"), '{ "name": "untyped-db" }');
    // Listing the @types package and the scoped module clears both.
    editJson(root, "packages/result/package.json", (json) => {
      json["peerDependencies"] = {
        zod: "catalog:peers",
        "untyped-db": "^1.0.0",
        "@types/untyped-db": "^1.0.0",
        "typed-db": "^1.0.0",
        "@other/rows": "^1.0.0",
      };
    });
    expect(await findings(root, ["packed-exports"], packWorkspace(root))).toEqual([]);
  });
});

describe("engines-floor counts only jobs that run the tests", () => {
  it("a Node version named by a job that runs no tests is no leg", async () => {
    const root = fixtureWorkspace({ before: "engines-floor" });
    writeFileSync(
      join(root, ".github/workflows/scan.yml"),
      [
        "on: push",
        "jobs:",
        "  scan:",
        "    runs-on: ubuntu-24.04",
        "    steps:",
        "      - uses: actions/setup-node@2222222222222222222222222222222222222222 # v7.2.0",
        "        with:",
        "          node-version: 24.11.0",
        "      - run: node scan.ts",
        "",
      ].join("\n"),
    );
    expect(await findings(root, ["engines-floor"])).toEqual([
      'engines-floor packages/checker/package.json: the floor 24.11.0 of engines.node ">=24.11.0" has no CI leg: no job that runs the tests uses Node 24.11.0 (test legs: 22.18.0, 26.14.0)',
    ]);
  });
});

/** A floor job over the matrix node: [22.18.0, 24.11.0]; `lines` are its steps, indented as steps. */
function floorJob(
  root: string,
  o: { readonly job?: readonly string[]; readonly steps: readonly string[] },
) {
  writeFileSync(
    join(root, ".github/workflows/floor.yml"),
    [
      "on: push",
      "jobs:",
      "  floor:",
      "    runs-on: ubuntu-24.04",
      ...(o.job ?? []),
      "    strategy:",
      "      matrix:",
      "        node: [22.18.0, 24.11.0]",
      "    steps:",
      ...o.steps,
      "",
    ].join("\n"),
  );
}

const SETUP_MATRIX = [
  "      - uses: actions/setup-node@2222222222222222222222222222222222222222 # v7.2.0",
  "        with:",
  "          node-version: ${{ matrix.node }}",
];
const SETUP_FILE = [
  "      - uses: actions/setup-node@2222222222222222222222222222222222222222 # v7.2.0",
  "        with:",
  "          node-version-file: package.json",
];
const NO_LEG_24 =
  'engines-floor packages/checker/package.json: the floor 24.11.0 of engines.node ">=24.11.0" has no CI leg: no job that runs the tests uses Node 24.11.0 (test legs: 22.18.0, 26.14.0)';

describe("engines-floor counts a matrix value only when a step selects Node from it", () => {
  it("a setup step on the matrix value gives each value a leg", async () => {
    const root = fixtureWorkspace({ before: "engines-floor" });
    floorJob(root, { steps: [...SETUP_MATRIX, "      - run: pnpm test"] });
    expect(await findings(root, ["engines-floor"])).toEqual([]);
  });

  it("a matrix no step uses gives no leg: every leg runs on the version file's Node", async () => {
    const root = fixtureWorkspace({ before: "engines-floor" });
    floorJob(root, { steps: [...SETUP_FILE, "      - run: pnpm test"] });
    expect(await findings(root, ["engines-floor"])).toEqual([NO_LEG_24]);
  });

  const env = ["    env:", "      pnpm_config_node_version: ${{ matrix.node }}"];
  for (const [label, o] of [
    [
      "a test step disabled by if: false",
      { job: env, steps: ["      - if: false", "        run: pnpm test"] },
    ],
    [
      "a test step disabled by if: ${{ false }}",
      { job: env, steps: ["      - if: ${{ false }}", "        run: pnpm test"] },
    ],
    [
      "a job disabled by if: false",
      { job: ["    if: false", ...env], steps: ["      - run: pnpm test"] },
    ],
  ] as const)
    it(`${label} gives no leg`, async () => {
      const root = fixtureWorkspace({ before: "engines-floor" });
      floorJob(root, o);
      expect(await findings(root, ["engines-floor"])).toEqual([NO_LEG_24]);
    });

  it("a command quoted inside another runs no tests", async () => {
    const root = fixtureWorkspace({ before: "engines-floor" });
    floorJob(root, { steps: [...SETUP_MATRIX, '      - run: echo "pnpm test is run elsewhere"'] });
    expect(await findings(root, ["engines-floor"])).toEqual([NO_LEG_24]);
  });

  it("reads the commands of a run, not the text in them", () => {
    for (const run of [
      "pnpm test",
      "pnpm -r --parallel test",
      "TMPDIR=x pnpm run check",
      "cd a && pnpm exec vitest run",
      "npx vitest",
      "node --test test/",
      "set -e\npnpm install \\\n  --frozen-lockfile\npnpm check",
    ])
      expect(runsTestCommand(run), run).toBe(true);
    for (const run of [
      'echo "pnpm test is run elsewhere"',
      "echo 'pnpm check'",
      "# pnpm test",
      "pnpm install --frozen-lockfile",
      'actual="$(pnpm exec node --version)"',
      "node scan.ts",
    ])
      expect(runsTestCommand(run), run).toBe(false);
  });
});

/**
 * A local reusable workflow shaped like node-gate: a check job on the version file and a floor job over a computed
 * matrix, each running `pnpm run` over the lines of an input. `floorEnv` false leaves pnpm_config_node_version out.
 */
function gateWorkflow(root: string, o: { readonly floorEnv?: boolean } = {}) {
  const runner = [
    "        run: |",
    '          mapfile -t lines <<< "${LINES}"',
    '          for line in "${lines[@]}"; do read -ra words <<< "${line}"; pnpm run "${words[@]}"; done',
  ];
  writeFileSync(
    join(root, ".github/workflows/gate.yml"),
    [
      "on:",
      "  workflow_call:",
      "    inputs:",
      "      scripts: { type: string, default: test }",
      '      floor-nodes: { type: string, default: "" }',
      "      floor-scripts: { type: string, default: test }",
      "      node: { type: string, default: lts }",
      "jobs:",
      "  plan:",
      "    runs-on: ubuntu-24.04",
      "    outputs:",
      "      floors: ${{ steps.plan.outputs.floors }}",
      "    steps:",
      "      - id: plan",
      "        run: echo floors=[] >> $GITHUB_OUTPUT",
      "  check:",
      "    runs-on: ubuntu-24.04",
      "    steps:",
      "      - uses: actions/setup-node@2222222222222222222222222222222222222222 # v7.2.0",
      "        with:",
      "          node-version: ${{ inputs.node }}",
      "      - env:",
      "          LINES: ${{ inputs.scripts }}",
      ...runner,
      "  floor:",
      "    needs: plan",
      "    runs-on: ubuntu-24.04",
      "    strategy:",
      "      matrix:",
      "        node: ${{ fromJSON(needs.plan.outputs.floors) }}",
      ...(o.floorEnv === false
        ? []
        : ["    env:", "      pnpm_config_node_version: ${{ matrix.node }}"]),
      "    steps:",
      "      - env:",
      "          LINES: ${{ inputs.floor-scripts }}",
      ...runner,
      "",
    ].join("\n"),
  );
}

/** A caller of the gate; `uses` defaults to the local path, `with` lines are indented as inputs. */
function gateCaller(
  root: string,
  withLines: readonly string[],
  uses = "./.github/workflows/gate.yml",
) {
  writeFileSync(
    join(root, ".github/workflows/caller.yml"),
    ["on: push", "jobs:", "  node:", `    uses: ${uses}`, "    with:", ...withLines, ""].join("\n"),
  );
}

describe("engines-floor follows a reusable workflow called by local path", () => {
  it("the call's floor-nodes give a leg each when a floor-scripts line runs the tests", async () => {
    const root = fixtureWorkspace({ before: "engines-floor" });
    gateWorkflow(root);
    gateCaller(root, [
      "      scripts: lint",
      "      floor-nodes: 24.11.0",
      "      floor-scripts: |",
      "        check --step test ${{ github.event_name == 'pull_request' && '--changed' || '' }}",
    ]);
    expect(await findings(root, ["engines-floor"])).toEqual([]);
  });

  it("the declared floor-scripts default counts when the caller leaves it out", async () => {
    const root = fixtureWorkspace({ before: "engines-floor" });
    gateWorkflow(root);
    gateCaller(root, ["      scripts: lint", "      floor-nodes: 22.18.0 24.11.0"]);
    expect(await findings(root, ["engines-floor"])).toEqual([]);
  });

  it("a Node input takes the call's value for the line runner that runs the tests", async () => {
    const root = fixtureWorkspace({ before: "engines-floor" });
    gateWorkflow(root);
    gateCaller(root, ["      node: 24.11.0", "      scripts: |", "        lint", "        test"]);
    expect(await findings(root, ["engines-floor"])).toEqual([]);
  });

  for (const [label, withLines, floorEnv, uses] of [
    [
      "floor-scripts that run no tests",
      ["      floor-nodes: 24.11.0", "      floor-scripts: lint"],
      true,
      undefined,
    ],
    [
      "a floor job that does not hand the matrix to pnpm",
      ["      floor-nodes: 24.11.0"],
      false,
      undefined,
    ],
    [
      "floor-nodes given as an expression",
      ["      floor-nodes: ${{ vars.FLOORS }}"],
      true,
      undefined,
    ],
    [
      "a Node input whose lines run no tests",
      ["      node: 24.11.0", "      scripts: lint", "      floor-scripts: lint"],
      true,
      undefined,
    ],
    [
      "a reusable workflow of another repository",
      ["      floor-nodes: 24.11.0"],
      true,
      "owner/repo/.github/workflows/gate.yml@2222222222222222222222222222222222222222",
    ],
  ] as const)
    it(`${label} gives no leg`, async () => {
      const root = fixtureWorkspace({ before: "engines-floor" });
      gateWorkflow(root, { floorEnv });
      gateCaller(root, withLines, uses);
      expect(await findings(root, ["engines-floor"])).toEqual([NO_LEG_24]);
    });
});

describe("one cause is one finding", () => {
  it("a floor many packages share and no leg covers is one finding at the workflows", async () => {
    const root = fixtureWorkspace();
    for (const name of ["base", "checker", "dev-config", "result"])
      editJson(root, `packages/${name}/package.json`, (json) => {
        json["engines"] = { node: ">=24.11.0" };
      });
    expect(await findings(root, ["engines-floor"])).toEqual([
      "engines-floor .github/workflows: no job that runs the tests uses Node 24.11.0, a floor of engines.node in 4 packages (packages/base, packages/checker, packages/dev-config, packages/result); add a leg on 24.11.0 (test legs: 22.18.0, 26.14.0)",
    ]);
  });

  it("no workflows at all is one engines-floor finding, not one per package", async () => {
    const root = fixtureWorkspace();
    rmSync(join(root, ".github"), { recursive: true });
    expect(await findings(root, ["engines-floor"])).toEqual([
      "engines-floor .github/workflows: holds no workflow, so no CI job runs the tests on a declared floor; add the workflow that tests every floor",
    ]);
  });
});

describe("map-deps names the chain and the import to change", () => {
  it("a subpath that re-exports the entry of a limited subpath is one finding at that re-export", async () => {
    const root = fixtureWorkspace();
    limitEdge(root, "base", "result", "./testing");
    const src = join(root, "packages/base/src");
    writeFileSync(join(src, "index.ts"), "export interface Clock {\n  now(): number;\n}\n");
    writeFileSync(
      join(src, "testing.ts"),
      'import { failure } from "@fixture/result";\nimport type { Clock } from "./index.ts";\n\nexport const reason: unknown = failure;\nexport const clockContract: { readonly name: string } = { name: "clock" };\nexport function describeClockConformance(make: () => Clock): void {\n  make();\n}\n',
    );
    writeFileSync(
      join(src, "node.ts"),
      `${readFileSync(join(src, "node.ts"), "utf8")}export { clockContract } from "./testing.ts";\n`,
    );
    expect(await findings(root, ["map-deps"])).toEqual([
      'map-deps packages/base/src/node.ts:8: this import leads "./node" into src/testing.ts, the entry of "./testing", and so to the import of @fixture/result at src/testing.ts:1; "./node" reaches it through src/node.ts -> src/testing.ts. keel-map.json limits result to "./testing" for base, so an application that loads only "./node" need not install it; import what it needs from a file that does not import result',
    ]);
  });
});

describe("messages that point at the fix", () => {
  it('a package out of step with "fixed" is one finding at that package, leading with the fix', async () => {
    const root = fixtureWorkspace();
    editJson(root, ".changeset/config.json", (json) => {
      json["fixed"] = [["@fixture/base", "@fixture/checker"]];
    });
    expect(await findings(root, ["fixed-groups"])).toEqual([
      'fixed-groups packages/checker/package.json: add keel.fixedGroup "foundation" to @fixture/checker, or take it out of "fixed" in .changeset/config.json: it is fixed with the packages of keel.fixedGroup "foundation" there',
      'fixed-groups packages/result/package.json: add @fixture/result to the group of keel.fixedGroup "foundation" in "fixed" of .changeset/config.json, or remove keel.fixedGroup from its package.json',
    ]);
  });

  it("a map entry with another home names the value expected", async () => {
    const root = fixtureWorkspace();
    const path = join(root, "keel-map.json");
    const map = keelMapSchema.parse(JSON.parse(readFileSync(path, "utf8")));
    const next = map.map((e) => (e.name === "checker" ? { ...e, home: "elsewhere" } : e));
    writeFileSync(path, `${JSON.stringify(next, null, 2)}\n`);
    const found = await findings(root, ["unique-names"]);
    expect(found).toHaveLength(1);
    expect(found[0]).toMatch(
      /^unique-names keel-map\.json:\d+: set "home" of checker to "keel": the package lives in this workspace, but keel-map\.json gives it the home "elsewhere"$/,
    );
  });

  it("a section holding only an HTML comment is empty", async () => {
    const root = fixtureWorkspace();
    const readme = join(root, "packages/result/README.md");
    writeFileSync(
      readme,
      readFileSync(readme, "utf8").replace(
        /## Testing\n[\s\S]*?\n## /,
        "## Testing\n\n<!-- todo -->\n\n## ",
      ),
    );
    const found = await findings(root, ["readme-sections"]);
    expect(found).toHaveLength(1);
    expect(found[0]).toMatch(/README\.md:\d+: the section "## Testing" is empty$/);
  });

  it("zod as a dependency gets one consistent piece of advice from each check", async () => {
    const root = fixtureWorkspace();
    editJson(root, "packages/checker/package.json", (json) => {
      json["dependencies"] = { zod: "^4.1.0" };
    });
    writeFileSync(
      join(root, "packages/checker/src/index.ts"),
      `${readFileSync(join(root, "packages/checker/src/index.ts"), "utf8")}import "zod";\n`,
    );
    expect(await findings(root, ["catalog-only", "peer-foundation"])).toEqual([
      'catalog-only packages/checker/package.json: dependencies.zod must come from a catalog; zod is a caret peer (see peer-foundation), so it belongs in peerDependencies as "catalog:peers"',
      'peer-foundation packages/checker/package.json: zod is in dependencies, but it is a caret peer: move it to peerDependencies as "catalog:peers"',
    ]);
  });
});
