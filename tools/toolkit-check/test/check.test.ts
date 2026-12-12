// Core rules outside the per-check fixtures: anti-vacuity, workspaces that cannot be judged, the planted
// offenders, import reading, floors and the vocabulary schemas.
import { mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { InvariantError } from "@keel-kit/result";
import { afterEach, describe, expect, it } from "vitest";
import { checkToolkit } from "../src/check.ts";
import { frontMatter, pendingChangesets } from "../src/checks/changesets.ts";
import { checkLayering, layeringJudge, platformJudge } from "../src/checks/code.ts";
import { floorsOf } from "../src/checks/workflows.ts";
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
import { cleanUp, fixedRegistry, fixtureWorkspace, packWorkspace, scratch } from "./workspaces.ts";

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
    expect(messages.some((m) => /differs at \.\/node/.test(m))).toBe(true);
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
      "platform packages/result/src/extra.ts:1: a neutral subpath imports the Node module node:fs",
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
        "      - run: node --version",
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
