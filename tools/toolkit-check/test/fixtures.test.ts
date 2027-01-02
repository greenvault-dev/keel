// One fixture workspace per check, each with the finding it must produce; the clean workspace produces none.
import { appendFileSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { checkToolkit } from "../src/check.ts";
import type { RegistryRead } from "../src/registry.ts";
import type { CheckFinding, ToolkitReport } from "../src/vocabulary.ts";
import {
  cleanUp,
  fixedRegistry,
  fixtureWorkspace,
  packWorkspace,
  publishedTarball,
} from "./workspaces.ts";

afterEach(cleanUp);

async function run(
  o: { before?: string; after?: string; registry?: RegistryRead } = {},
): Promise<ToolkitReport> {
  const root = fixtureWorkspace({
    ...(o.before === undefined ? {} : { before: o.before }),
    ...(o.after === undefined ? {} : { after: o.after }),
  });
  const result = await checkToolkit(root, {
    base: "HEAD",
    packedDir: packWorkspace(root),
    registry: o.registry ?? fixedRegistry(),
  });
  if (!result.ok) throw new Error(result.error.message);
  return result.value;
}

const brief = (findings: readonly CheckFinding[]): string[] =>
  findings.map((f) => `${f.check} ${f.where}`).toSorted();

// What `changeset version` does: the changeset goes, the version rises and a changelog appears.
const versioned = (): string => {
  const root = fixtureWorkspace({ before: "changeset-named" });
  rmSync(join(root, ".changeset/tidy-result.md"));
  const manifest = join(root, "packages/result/package.json");
  const text = readFileSync(manifest, "utf8");
  writeFileSync(manifest, text.replace('"version": "0.0.0"', '"version": "0.2.0"'));
  writeFileSync(join(root, "packages/result/CHANGELOG.md"), "# @fixture/result\n\n## 0.2.0\n");
  return root;
};
const findingsOf = async (root: string): Promise<string[]> => {
  const registry = fixedRegistry(
    new Map([
      ["@fixture/result", { version: "0.1.0", tarball: publishedTarball("api-diff", "result") }],
    ]),
  );
  const report = await checkToolkit(root, {
    base: "HEAD",
    packedDir: packWorkspace(root),
    registry,
  });
  if (!report.ok) throw new Error(report.error.message);
  return brief(report.value.findings);
};

describe("the clean workspace", () => {
  it("has no findings, and every check examined something", async () => {
    const report = await run();
    expect(report.findings).toEqual([]);
    expect(Object.values(report.examined).every((n) => n !== undefined && n > 0)).toBe(true);
    expect(Object.keys(report.examined)).toHaveLength(21);
  });

  it("notes that nothing is published instead of passing api-diff silently", async () => {
    const report = await run();
    expect(report.notes.map((n) => `${n.check} ${n.where}`).toSorted()).toEqual([
      "api-diff packages/base/package.json",
      "api-diff packages/checker/package.json",
      "api-diff packages/dev-config/package.json",
      "api-diff packages/result/package.json",
    ]);
    expect(report.notes[0]?.message).toMatch(/no published baseline/);
  });
});

const cases: readonly {
  readonly fixture: string;
  readonly findings: readonly string[];
  readonly message?: RegExp;
  /** Patterns that each match exactly one finding's message. */
  readonly messages?: readonly RegExp[];
  readonly after?: boolean;
}[] = [
  {
    fixture: "manifest",
    findings: ["manifest packages/checker/package.json"],
    message: /"keel" is invalid/,
  },
  {
    fixture: "layering",
    // The planted import names a package the manifest does not list, so the packed declaration cannot resolve it.
    findings: [
      "layering packages/result/src/index.ts:1",
      "packed-exports packages/result (packed)",
    ],
    message:
      /a type import of @fixture\/feature \(core\), above this package's layer \(foundation\)/,
  },
  {
    fixture: "layering-tooling",
    findings: [
      "layering packages/base/src/testing.ts:1",
      "packed-exports packages/base (packed)",
      "platform packages/base/src/testing.ts:1",
    ],
    message: /tooling package @fixture\/checker/,
  },
  {
    fixture: "platform",
    findings: ["platform packages/result/src/index.ts:1"],
    message: /a neutral subpath imports the Node module node:fs/,
  },
  {
    fixture: "platform-lint",
    findings: [
      "platform packages/base/.oxlintrc.json",
      "platform packages/base/.oxlintrc.json",
      "platform packages/base/.oxlintrc.json",
      "platform packages/base/.oxlintrc.json",
      "platform packages/base/.oxlintrc.json",
      "platform packages/base/src/index.ts",
    ],
    messages: [
      /^src\/index\.ts is reached by the neutral subpath "\.", but the override src\/index\.ts lets it use Node$/,
      /^src\/node\.ts is the entry of the node subpath \.\/node in keel\.platforms but is missing/,
      /^the override lists src\/gone\.ts, which matches no source a non-neutral subpath or bin reaches$/,
      /^src\/node-read\.ts references the Node types but is missing from the override's files$/,
      /^src\/node-argv\.ts imports the Node module node:process but is missing from the override's files$/,
      /^a neutral source references the Node types: the neutral subpath "\." reaches it/,
    ],
  },
  {
    fixture: "cycles",
    findings: ["cycles keel-map.json:21"],
    message: /cycle among base, checker/,
  },
  {
    fixture: "unique-names",
    findings: ["unique-names keel-map.json:63", "unique-names packages/checker/package.json"],
    message: /dev-config is listed twice/,
  },
  {
    fixture: "map-deps",
    findings: ["map-deps packages/checker/package.json"],
    message: /depends on base, which keel-map.json does not list for checker/,
  },
  {
    fixture: "waves",
    findings: ["waves keel-map.json:34"],
    message: /checker \(wave 1\) depends on base \(wave 2\)/,
  },
  {
    fixture: "map-deps-optional",
    findings: ["map-deps packages/checker/package.json"],
    message: /base is an optional peer here but a required edge of every subpath/,
  },
  { fixture: "map-deps-optional-only", findings: [] },
  { fixture: "waves-optional", findings: [] },
  {
    fixture: "testing-subpath",
    findings: [
      "testing-subpath packages/base/package.json",
      "testing-subpath packages/base/src/testing.ts",
      "testing-subpath packages/base/src/testing.ts",
    ],
    message: /declares the seam timer but exports no \.\/testing\/timer/,
  },
  {
    fixture: "fake-owner",
    findings: ["fake-owner packages/result/src/testing/clock.ts"],
    message: /a fake of the seam clock, which base owns/,
  },
  {
    fixture: "fake-owner-named",
    findings: ["fake-owner packages/result/src/testing/fakes.ts:1"],
    message: /declares fakeClock, a fake of the seam clock, which base owns/,
  },
  { fixture: "fake-owner-reexport", findings: [] },
  {
    fixture: "packed-exports",
    findings: [
      "packed-exports packages/base (packed)",
      "packed-exports packages/base/package.json",
    ],
    message: /publishConfig\.exports must equal exports without "keel-source"/,
  },
  {
    fixture: "packed-exports-target",
    findings: ["packed-exports packages/result (packed)"],
    message: /^\. points at \.\/dist\/gone\.d\.ts, which is not in the tarball$/,
  },
  {
    fixture: "files",
    findings: [
      "files packages/checker (packed)",
      "files packages/checker (packed)",
      "files packages/checker/package.json",
    ],
    message: /maps to \.\.\/src\/(bin|index)\.ts, which is not in the tarball|must list src/,
  },
  {
    fixture: "readme-sections",
    findings: ["readme-sections packages/result/README.md"],
    message: /missing the section "## Seams"/,
  },
  {
    fixture: "catalog-only",
    findings: ["catalog-only packages/checker/package.json"],
    message: /devDependencies\.typescript must come from the catalog/,
  },
  {
    fixture: "peer-foundation",
    findings: ["peer-foundation packages/checker/package.json"],
    message:
      /^@fixture\/result is in dependencies, but it is a caret peer: move it to peerDependencies as "workspace:\^"$/,
  },
  {
    fixture: "engines-floor",
    findings: ["engines-floor packages/checker/package.json"],
    message: /the floor 24\.11\.0 .* has no CI leg/,
  },
  {
    fixture: "action-pins",
    findings: ["action-pins .github/workflows/ci.yml:7, .github/workflows/ci.yml:17"],
    message: /actions\/checkout is pinned to 2 different SHAs/,
  },
  {
    fixture: "fixed-groups",
    findings: ["fixed-groups .changeset/config.json"],
    message:
      /^add the group \["@fixture\/base","@fixture\/result"\] to "fixed": keel\.fixedGroup "foundation" declares it, and "fixed" holds none of its packages$/,
  },
  {
    fixture: "source-condition",
    findings: [
      "source-condition packages/base/tsconfig.json",
      "source-condition packages/result/package.json",
    ],
    messages: [
      /^compilerOptions\.customConditions must include "keel-source"$/,
      /^exports\["\."\]: "keel-source" must be the first condition, found \["types","keel-source","default"\]$/,
    ],
  },
  {
    fixture: "source-condition-missing",
    findings: [
      "platform packages/base/package.json",
      "platform packages/result/package.json",
      "source-condition packages/base/package.json",
      "source-condition packages/result/package.json",
      "testing-subpath packages/base/package.json",
    ],
    message: /exports\["\."\] exports code but has no "keel-source" condition/,
  },
  {
    fixture: "publisher",
    findings: ["publisher packages/checker/package.json"],
    message: /"author" must be "Fixture"/,
  },
  {
    fixture: "changeset-present",
    findings: ["changeset-present packages/result/package.json"],
    message: /src\/index\.ts\) but no pending changeset names @fixture\/result/,
    after: true,
  },
  { fixture: "changeset-named", findings: [], after: true },
];

describe("each fixture produces the finding of its check", () => {
  for (const c of cases) {
    it(c.fixture, async () => {
      const report = await run(c.after === true ? { after: c.fixture } : { before: c.fixture });
      expect(brief(report.findings)).toEqual([...c.findings].toSorted());
      if (c.message !== undefined)
        expect(report.findings.some((f) => c.message?.test(f.message) === true)).toBe(true);
      for (const pattern of c.messages ?? [])
        expect(
          report.findings.filter((f) => pattern.test(f.message)),
          String(pattern),
        ).toHaveLength(1);
    });
  }

  it("api-diff: a changed API with no changeset", async () => {
    const registry = fixedRegistry(
      new Map([
        ["@fixture/result", { version: "0.1.0", tarball: publishedTarball("api-diff", "result") }],
      ]),
    );
    const report = await run({ registry });
    expect(brief(report.findings)).toEqual(["api-diff packages/result/package.json"]);
    expect(report.findings[0]?.message).toMatch(/differs from 0\.1\.0 \(dist\/index\.d\.ts\)/);
  });

  it("api-diff: a changed API named by a pending changeset passes", async () => {
    const registry = fixedRegistry(
      new Map([
        ["@fixture/result", { version: "0.1.0", tarball: publishedTarball("api-diff", "result") }],
      ]),
    );
    const report = await run({ before: "changeset-named", registry });
    expect(report.findings).toEqual([]);
  });

  describe("a version commit", () => {
    it("needs no changeset, and its unpublished version carries the API change", async () => {
      expect(await findingsOf(versioned())).toEqual([]);
    });

    it("is an ordinary change once it touches a source or anything else in the manifest", async () => {
      const source = versioned();
      appendFileSync(join(source, "packages/result/src/index.ts"), "\n// more\n");
      expect(await findingsOf(source)).toEqual(["changeset-present packages/result/package.json"]);

      const manifest = versioned();
      const path = join(manifest, "packages/result/package.json");
      writeFileSync(path, readFileSync(path, "utf8").replace("{", '{\n  "sideEffects": false,'));
      expect(await findingsOf(manifest)).toEqual([
        "changeset-present packages/result/package.json",
      ]);
    });
  });

  it("api-diff: a registry that fails is a finding, never a pass", async () => {
    const registry: RegistryRead = {
      latest: async (name) => {
        const { RegistryFailures } = await import("../src/failures.ts");
        const { err } = await import("@keel-kit/result");
        return err(RegistryFailures.make("unreachable", "offline", { name, reason: "TypeError" }));
      },
    };
    const report = await run({ registry });
    // One cause is one finding, with the other packages it stopped counted.
    expect(brief(report.findings)).toEqual(["api-diff packages/base/package.json"]);
    expect(report.findings[0]?.message).toMatch(
      /^the registry read failed \(unreachable\): offline; the same failure stopped 3 more packages \(@fixture\/checker, @fixture\/dev-config, @fixture\/result\), so none of their APIs was compared$/,
    );
  });
});
