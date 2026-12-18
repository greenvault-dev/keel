import { spawnSync } from "node:child_process";
import {
  chmodSync,
  cpSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  readlinkSync,
  realpathSync,
  rmSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { checkConsumer } from "../src/index.ts";
import {
  keelLink,
  keelUnlink,
  LINK_STATE_FILE,
  readLinkState,
  repositoryRoot,
} from "../src/link.ts";
import { cleanRepo, json, type Manager, S, writeRepo } from "./repos.ts";

const disposers: (() => void)[] = [];
afterEach(() => {
  for (const dispose of disposers.splice(0)) dispose();
});

function keelCheckout(): string {
  const keel = writeRepo({
    "package.json": json({ name: "keel-workspace", private: true }),
    "pnpm-workspace.yaml": "packages:\n  - packages/*\n",
    "packages/result/package.json": json({ name: `${S}/result` }),
    "packages/base/package.json": json({ name: `${S}/base` }),
  });
  disposers.push(keel.dispose);
  // By its real path, as keelLink records it: the temp folder may sit behind a symbolic link.
  return realpathSync(keel.root);
}

/** A consumer with result installed the way the manager installs it: a symlink into the store, or a directory. */
function consumer(manager: Manager): string {
  const repo = writeRepo({
    ...cleanRepo(manager),
    "node_modules/.store/result/index.js": "export const installed = true;\n",
  });
  disposers.push(repo.dispose);
  const entry = join(repo.root, "node_modules", S, "result");
  mkdirSync(join(repo.root, "node_modules", S), { recursive: true });
  if (manager === "pnpm") {
    symlinkSync("../.store/result", entry, "dir");
  } else {
    mkdirSync(entry);
    writeFileSync(join(entry, "index.js"), "export const installed = true;\n");
  }
  return repo.root;
}

const findings = async (root: string): Promise<string[]> => {
  const result = await checkConsumer(root);
  return result.ok ? result.value.map((f) => f.check) : [result.error.kind];
};

describe("keelLink and keelUnlink", () => {
  for (const manager of ["pnpm", "npm"] as const) {
    it(`links and restores a ${manager} install`, async () => {
      const keel = keelCheckout();
      const root = consumer(manager);
      const entry = join(root, "node_modules", S, "result");

      const linked = keelLink(root, keel, ["result"]);
      expect(linked.ok).toBe(true);
      expect(readlinkSync(entry)).toBe(join(keel, "packages/result"));
      expect(await findings(root)).toEqual(["link-state"]);

      expect(keelUnlink(root)).toEqual({
        ok: true,
        value: { restored: [`node_modules/${S}/result`], untouched: [], skipped: [] },
      });
      if (manager === "pnpm") expect(readlinkSync(entry)).toBe("../.store/result");
      else expect(readFileSync(join(entry, "index.js"), "utf8")).toContain("installed");
      expect(lstatSync(join(root, "node_modules")).isDirectory()).toBe(true);
      expect(await findings(root)).toEqual([]);
    });
  }

  it("changes nothing for a package keel does not have or that is not installed", () => {
    const keel = keelCheckout();
    const root = consumer("pnpm");
    const unknown = keelLink(root, keel, ["result", "nope"]);
    expect(unknown.ok ? undefined : unknown.error.kind).toBe("unknown_package");
    const missing = keelLink(root, keel, ["base"]);
    expect(missing.ok ? undefined : missing.error.kind).toBe("not_installed");
    expect(readlinkSync(join(root, "node_modules", S, "result"))).toBe("../.store/result");
    expect(() => lstatSync(join(root, LINK_STATE_FILE))).toThrow();
  });

  it("refuses an unlink with nothing linked", () => {
    const root = consumer("pnpm");
    const none = keelUnlink(root);
    expect(none.ok ? undefined : none.error.kind).toBe("not_linked");
  });

  it("names the same package twice (short and full) without failing half-way", () => {
    const keel = keelCheckout();
    const root = consumer("npm");
    const linked = keelLink(root, keel, ["result", `${S}/result`]);
    expect(linked.ok ? linked.value.state.links.map((l) => l.path) : linked.error.kind).toEqual([
      `node_modules/${S}/result`,
    ]);
  });

  it("undoes a link that stopped after moving the original aside", () => {
    const keel = keelCheckout();
    const root = consumer("npm");
    const entry = join(root, "node_modules", S, "result");
    expect(keelLink(root, keel, ["result"]).ok).toBe(true);
    // As if the process died between the move and the symlink: the entry is gone, the stash stays.
    unlinkSync(entry);

    expect(keelUnlink(root)).toEqual({
      ok: true,
      value: { restored: [`node_modules/${S}/result`], untouched: [], skipped: [] },
    });
    expect(readFileSync(join(entry, "index.js"), "utf8")).toContain("installed");
    expect(existsSync(join(root, LINK_STATE_FILE))).toBe(false);
  });

  it("recreates a pnpm store link that a stopped link removed", () => {
    const keel = keelCheckout();
    const root = consumer("pnpm");
    const entry = join(root, "node_modules", S, "result");
    expect(keelLink(root, keel, ["result"]).ok).toBe(true);
    unlinkSync(entry);

    expect(keelUnlink(root).ok).toBe(true);
    expect(readlinkSync(entry)).toBe("../.store/result");
  });

  it("leaves an entry an install replaced, and drops the stale stash", () => {
    const keel = keelCheckout();
    const root = consumer("npm");
    const entry = join(root, "node_modules", S, "result");
    expect(keelLink(root, keel, ["result"]).ok).toBe(true);
    unlinkSync(entry);
    mkdirSync(entry);
    writeFileSync(join(entry, "index.js"), "export const reinstalled = true;\n");

    expect(keelUnlink(root)).toEqual({
      ok: true,
      value: { restored: [], untouched: [], skipped: [`node_modules/${S}/result`] },
    });
    expect(readFileSync(join(entry, "index.js"), "utf8")).toContain("reinstalled");
    expect(existsSync(join(root, "node_modules/.keel-link"))).toBe(false);
  });
});

/**
 * Installs the packages in the workspace package apps/web the way the manager installs them: a
 * pnpm-style store link, or an npm-style directory.
 */
function installInWeb(root: string, names: readonly string[], manager: Manager = "pnpm"): string {
  const modules = join(root, "apps/web/node_modules", S);
  mkdirSync(modules, { recursive: true });
  for (const name of names) {
    if (manager === "pnpm") {
      symlinkSync(`../../../../node_modules/.store/${name}`, join(modules, name), "dir");
    } else {
      mkdirSync(join(modules, name));
      writeFileSync(join(modules, name, "index.js"), `export const ${name} = true;\n`);
    }
  }
  return modules;
}

/** The entry paths .keel/link-state.json lists, in order. */
function statePaths(root: string): string[] {
  const state = readLinkState(root);
  return state.ok ? (state.value?.links.map((l) => l.path) ?? []) : [state.error.kind];
}

/** Whether the entry is a link to the package in the keel checkout, else what is there. */
function pointsAt(entry: string, keel: string, name: string): boolean {
  return lstatSync(entry).isSymbolicLink() && readlinkSync(entry) === join(keel, "packages", name);
}

describe("adding to a standing link", () => {
  for (const manager of ["pnpm", "npm"] as const) {
    it(`adds a package to a ${manager} link and unlinks both`, () => {
      const keel = keelCheckout();
      const root = consumer(manager);
      const web = installInWeb(root, ["base"], manager);
      const result = join(root, "node_modules", S, "result");
      expect(keelLink(root, keel, ["result"]).ok).toBe(true);

      const added = keelLink(root, keel, ["base"]);
      expect(added.ok ? added.value.added.map((l) => l.path) : added.error.kind).toEqual([
        `apps/web/node_modules/${S}/base`,
      ]);
      expect(statePaths(root)).toEqual([
        `node_modules/${S}/result`,
        `apps/web/node_modules/${S}/base`,
      ]);
      expect(pointsAt(result, keel, "result")).toBe(true);
      expect(pointsAt(join(web, "base"), keel, "base")).toBe(true);

      expect(keelUnlink(root)).toEqual({
        ok: true,
        value: {
          restored: [`apps/web/node_modules/${S}/base`, `node_modules/${S}/result`],
          untouched: [],
          skipped: [],
        },
      });
      expect(pointsAt(result, keel, "result")).toBe(false);
      expect(pointsAt(join(web, "base"), keel, "base")).toBe(false);
    });

    // The case needs a folder the process may not write to; root writes everywhere.
    it.skipIf(process.getuid?.() === 0)(
      `keeps a ${manager} link whole when an add stops half-way`,
      () => {
        const keel = keelCheckout();
        const root = consumer(manager);
        const web = installInWeb(root, ["base"], manager);
        const result = join(root, "node_modules", S, "result");
        expect(keelLink(root, keel, ["result"]).ok).toBe(true);
        const before = readFileSync(join(root, LINK_STATE_FILE), "utf8");
        chmodSync(web, 0o555);
        disposers.unshift(() => chmodSync(web, 0o755));

        const added = keelLink(root, keel, ["base"]);
        expect(added.ok ? undefined : added.error).toMatchObject({
          kind: "io",
          path: `apps/web/node_modules/${S}/base`,
          message: expect.stringMatching(
            /EACCES.*the earlier link stands; fix that and run keel-link again/,
          ),
        });
        chmodSync(web, 0o755);
        // The earlier link is still linked, and the state lists exactly what is on disk.
        expect(pointsAt(result, keel, "result")).toBe(true);
        expect(pointsAt(join(web, "base"), keel, "base")).toBe(false);
        expect(readFileSync(join(root, LINK_STATE_FILE), "utf8")).toBe(before);

        expect(keelUnlink(root)).toEqual({
          ok: true,
          value: { restored: [`node_modules/${S}/result`], untouched: [], skipped: [] },
        });
        if (manager === "pnpm") expect(readlinkSync(result)).toBe("../.store/result");
        else expect(readFileSync(join(result, "index.js"), "utf8")).toContain("installed");
        expect(existsSync(join(root, LINK_STATE_FILE))).toBe(false);
      },
    );
  }

  it("changes nothing when every named entry is linked already, and links a new install", () => {
    const keel = keelCheckout();
    const root = consumer("pnpm");
    expect(keelLink(root, keel, ["result"]).ok).toBe(true);
    const before = readFileSync(join(root, LINK_STATE_FILE), "utf8");

    const again = keelLink(root, keel, [`${S}/result`]);
    expect(again.ok ? again.value.added : again.error.kind).toEqual([]);
    expect(readFileSync(join(root, LINK_STATE_FILE), "utf8")).toBe(before);

    // An install since the link put result into apps/web too: naming result again links that entry.
    const web = installInWeb(root, ["result"]);
    const more = keelLink(root, keel, ["result"]);
    expect(more.ok ? more.value.added.map((l) => l.path) : more.error.kind).toEqual([
      `apps/web/node_modules/${S}/result`,
    ]);
    expect(pointsAt(join(web, "result"), keel, "result")).toBe(true);
    expect(pointsAt(join(root, "node_modules", S, "result"), keel, "result")).toBe(true);
  });

  it("refuses an add from another keel checkout, and accepts the same one by another path", () => {
    const keel = keelCheckout();
    const other = keelCheckout();
    const root = consumer("pnpm");
    installInWeb(root, ["base"]);
    expect(keelLink(root, keel, ["result"]).ok).toBe(true);
    const before = readFileSync(join(root, LINK_STATE_FILE), "utf8");

    const refused = keelLink(root, other, ["base"]);
    expect(refused.ok ? undefined : refused.error).toMatchObject({
      kind: "already_linked",
      keelDir: keel,
      message: expect.stringContaining("add packages from that checkout, or run keel-unlink"),
    });
    expect(readFileSync(join(root, LINK_STATE_FILE), "utf8")).toBe(before);

    const alias = join(root, "keel-alias");
    symlinkSync(keel, alias, "dir");
    const added = keelLink(root, alias, ["base"]);
    expect(added.ok ? added.value.state.keelDir : added.error.kind).toBe(keel);
    // The entry and the state both name the checkout by its real path.
    expect(readlinkSync(join(root, "apps/web/node_modules", S, "base"))).toBe(
      join(keel, "packages/base"),
    );
  });

  it("links through an alias path by the checkout's real path", () => {
    const keel = keelCheckout();
    const root = consumer("npm");
    const alias = join(root, "keel-alias");
    symlinkSync(keel, alias, "dir");
    const linked = keelLink(root, alias, ["result"]);
    expect(linked.ok ? linked.value.state.keelDir : linked.error.kind).toBe(keel);
    expect(readlinkSync(join(root, "node_modules", S, "result"))).toBe(
      join(keel, "packages/result"),
    );
    expect(keelUnlink(root).ok).toBe(true);
    expect(lstatSync(join(root, "node_modules", S, "result")).isDirectory()).toBe(true);
  });

  it("tells a path that is no keel checkout so, with a link standing too", () => {
    const keel = keelCheckout();
    const root = consumer("pnpm");
    const nowhere = join(root, "not-keel");
    mkdirSync(nowhere);
    const first = keelLink(root, nowhere, ["result"]);
    expect(first.ok ? undefined : first.error.kind).toBe("not_a_keel_checkout");
    expect(keelLink(root, keel, ["result"]).ok).toBe(true);
    const before = readFileSync(join(root, LINK_STATE_FILE), "utf8");
    const added = keelLink(root, nowhere, ["result"]);
    expect(added.ok ? undefined : added.error.kind).toBe("not_a_keel_checkout");
    expect(readFileSync(join(root, LINK_STATE_FILE), "utf8")).toBe(before);
  });
});

describe("an interrupted link", () => {
  // The case needs a folder the process may not write to; root writes everywhere.
  it.skipIf(process.getuid?.() === 0)(
    "says why and what to do, and the unlink tells untouched entries from replaced ones",
    () => {
      const keel = keelCheckout();
      const root = consumer("pnpm");
      const web = installInWeb(root, ["result", "base"]);
      chmodSync(web, 0o555);
      disposers.unshift(() => chmodSync(web, 0o755));

      const linked = keelLink(root, keel, ["result", "base"]);
      expect(linked.ok ? undefined : linked.error).toMatchObject({
        kind: "io",
        path: `apps/web/node_modules/${S}/result`,
        message: expect.stringMatching(
          /EACCES.*fix that and run keel-link again to finish the link, or run keel-unlink to undo the partial link$/,
        ),
      });
      chmodSync(web, 0o755);

      // The state lists what is on disk: the root entry, not the two the link never reached.
      expect(statePaths(root)).toEqual([`node_modules/${S}/result`]);

      // Running the same link again, the cause fixed, finishes it.
      const again = keelLink(root, keel, ["result", "base"]);
      expect(again.ok ? again.value.added.map((l) => l.path) : again.error.kind).toEqual([
        `apps/web/node_modules/${S}/result`,
        `apps/web/node_modules/${S}/base`,
      ]);
      expect(keelUnlink(root)).toEqual({
        ok: true,
        value: {
          restored: [
            `apps/web/node_modules/${S}/base`,
            `apps/web/node_modules/${S}/result`,
            `node_modules/${S}/result`,
          ],
          untouched: [],
          skipped: [],
        },
      });
      expect(readlinkSync(join(root, "node_modules", S, "result"))).toBe("../.store/result");
      expect(readlinkSync(join(web, "base"))).toBe("../../../../node_modules/.store/base");
    },
  );

  it.skipIf(process.getuid?.() === 0)(
    "leaves no state when the first entry of a first link could not be touched",
    () => {
      const keel = keelCheckout();
      const root = writeRepo(cleanRepo("pnpm"));
      disposers.push(root.dispose);
      const web = installInWeb(root.root, ["base"]);
      chmodSync(web, 0o555);
      disposers.unshift(() => chmodSync(web, 0o755));

      const linked = keelLink(root.root, keel, ["base"]);
      expect(linked.ok ? undefined : linked.error.message).toMatch(
        /EACCES.*nothing was changed; fix that and run keel-link again$/,
      );
      expect(existsSync(join(root.root, LINK_STATE_FILE))).toBe(false);
    },
  );

  // A link killed after writing its state, before or while changing entries: the state is the one
  // keelLink itself wrote, put back after an unlink, and the entries are as the kill left them.
  for (const manager of ["pnpm", "npm"] as const) {
    it(`undoes a ${manager} link killed before or part-way through its changes`, () => {
      const keel = keelCheckout();
      const root = consumer(manager);
      const web = installInWeb(root, ["base"], manager);
      const statePath = join(root, LINK_STATE_FILE);
      expect(keelLink(root, keel, ["result", "base"]).ok).toBe(true);
      const written = readFileSync(statePath, "utf8");
      expect(keelUnlink(root).ok).toBe(true);
      const original = (entry: string): boolean =>
        !pointsAt(entry, keel, "result") && !pointsAt(entry, keel, "base");
      const result = join(root, "node_modules", S, "result");

      // Killed before any change: every entry untouched.
      mkdirSync(join(root, ".keel"), { recursive: true });
      writeFileSync(statePath, written);
      expect(keelUnlink(root)).toEqual({
        ok: true,
        value: {
          restored: [],
          untouched: [`apps/web/node_modules/${S}/base`, `node_modules/${S}/result`],
          skipped: [],
        },
      });
      expect([original(result), original(join(web, "base"))]).toEqual([true, true]);
      expect(existsSync(statePath)).toBe(false);

      // Killed after the first entry: it is restored, the other left untouched.
      expect(keelLink(root, keel, ["result"]).ok).toBe(true);
      writeFileSync(statePath, written);
      expect(keelUnlink(root)).toEqual({
        ok: true,
        value: {
          restored: [`node_modules/${S}/result`],
          untouched: [`apps/web/node_modules/${S}/base`],
          skipped: [],
        },
      });
      expect([original(result), original(join(web, "base"))]).toEqual([true, true]);
      if (manager === "pnpm") expect(readlinkSync(result)).toBe("../.store/result");
      else expect(readFileSync(join(result, "index.js"), "utf8")).toContain("installed");
    });
  }
});

describe("the repository root", () => {
  it("is the workspace root for a workspace package, and the link helpers refuse to act there", () => {
    const keel = keelCheckout();
    const root = consumer("pnpm");
    const web = join(root, "apps/web");
    expect(repositoryRoot(web)).toBe(root);
    expect(repositoryRoot(join(web, "src/deep"))).toBe(root);
    expect(repositoryRoot(root)).toBe(root);

    const linked = keelLink(web, keel, ["result"]);
    expect(linked.ok ? undefined : linked.error).toMatchObject({
      kind: "not_repository_root",
      root,
    });
    const unlinked = keelUnlink(web);
    expect(unlinked.ok ? undefined : unlinked.error.kind).toBe("not_repository_root");
    expect(existsSync(join(web, LINK_STATE_FILE))).toBe(false);
    expect(readlinkSync(join(root, "node_modules", S, "result"))).toBe("../.store/result");
  });

  it("finds and undoes a link state a link from inside a workspace package left there", async () => {
    const keel = keelCheckout();
    const root = consumer("pnpm");
    const modules = installInWeb(root, []);
    const entry = join(modules, "result");
    symlinkSync(join(keel, "packages/result"), entry, "dir");
    const stray = join(root, "apps/web", LINK_STATE_FILE);
    mkdirSync(join(root, "apps/web/.keel"));
    writeFileSync(
      stray,
      JSON.stringify({
        keelDir: keel,
        links: [
          {
            package: `${S}/result`,
            path: `node_modules/${S}/result`,
            linkedTo: join(keel, "packages/result"),
            restore: { kind: "symlink", target: "../../../../node_modules/.store/result" },
          },
        ],
      }),
    );
    const check = await checkConsumer(root);
    expect(check.ok ? check.value.map((f) => `${f.check} ${f.where}`) : check.error.kind).toEqual([
      `link-state apps/web/${LINK_STATE_FILE}`,
    ]);
    const again = keelLink(root, keel, ["result"]);
    expect(again.ok ? undefined : again.error).toMatchObject({
      kind: "already_linked",
      keelDir: keel,
      message: expect.stringContaining("run keel-unlink, then keel-link with all the packages"),
    });

    expect(keelUnlink(root)).toEqual({
      ok: true,
      value: { restored: [`apps/web/node_modules/${S}/result`], untouched: [], skipped: [] },
    });
    expect(readlinkSync(entry)).toBe("../../../../node_modules/.store/result");
    expect(existsSync(stray)).toBe(false);
  });
});

/** Runs a bin from source, as Node strips its types. */
function runBin(
  name: string,
  args: readonly string[],
  cwd: string,
): { status: number | null; stdout: string; stderr: string } {
  const bin = join(import.meta.dirname, "../src/bin", `${name}.ts`);
  return spawnSync(process.execPath, ["--conditions=keel-source", bin, ...args], {
    cwd,
    encoding: "utf8",
  });
}

describe("the bins", () => {
  for (const flag of ["-h", "--help"]) {
    it(`keel-unlink ${flag} prints usage and leaves the link in place`, () => {
      const keel = keelCheckout();
      const root = consumer("pnpm");
      const entry = join(root, "node_modules", S, "result");
      expect(keelLink(root, keel, ["result"]).ok).toBe(true);

      const out = runBin("keel-unlink", [flag], root);
      expect([out.status, out.stdout]).toEqual([0, expect.stringContaining("usage: keel-unlink")]);
      expect(readlinkSync(entry)).toBe(join(keel, "packages/result"));
    });
  }

  it("keel-unlink refuses an argument it does not understand and changes nothing", () => {
    const keel = keelCheckout();
    const root = consumer("pnpm");
    expect(keelLink(root, keel, ["result"]).ok).toBe(true);

    for (const args of [["--force"], ["extra"]]) {
      const out = runBin("keel-unlink", args, root);
      expect([out.status, out.stderr]).toEqual([2, expect.stringContaining("usage: keel-unlink")]);
    }
    expect(existsSync(join(root, LINK_STATE_FILE))).toBe(true);
  });

  it("keel-check and keel-link answer --help with usage, and refuse an unknown flag", () => {
    const root = consumer("pnpm");
    for (const name of ["keel-check", "keel-link"]) {
      const help = runBin(name, ["--help"], root);
      expect([help.status, help.stdout]).toEqual([0, expect.stringContaining(`usage: ${name}`)]);
      const bad = runBin(name, ["--nope", "x", "y"], root);
      expect([bad.status, bad.stderr]).toEqual([2, expect.stringContaining(`usage: ${name}`)]);
    }
    expect(existsSync(join(root, LINK_STATE_FILE))).toBe(false);
  });

  it("names an unknown option in its own words", () => {
    const root = consumer("pnpm");
    const out = runBin("keel-check", ["--json"], root);
    expect([out.status, out.stderr]).toEqual([
      2,
      expect.stringContaining('keel-check: unknown option "--json"\n'),
    ]);
  });

  it("keel-link run from a workspace package links at the repository root", () => {
    const keel = keelCheckout();
    const root = consumer("pnpm");
    const out = runBin("keel-link", [keel, "result"], join(root, "apps/web"));
    expect(out.status).toBe(0);
    expect(existsSync(join(root, LINK_STATE_FILE))).toBe(true);
    expect(existsSync(join(root, "apps/web", LINK_STATE_FILE))).toBe(false);
    const again = runBin("keel-link", [keel, "result"], join(root, "apps/web"));
    expect([again.status, again.stdout]).toEqual([
      0,
      expect.stringContaining("keel-link: already linked, nothing to add"),
    ]);
    const undo = runBin("keel-unlink", [], join(root, "apps/web"));
    expect([undo.status, undo.stdout]).toEqual([0, expect.stringContaining("restored")]);
    expect(existsSync(join(root, LINK_STATE_FILE))).toBe(false);
  });

  it("reports the exact installed tool version before loading linked packages", () => {
    const root = consumer("npm");
    const tool = vendorTool(root);
    const version = "1.2.3-preview.4+local";
    writeFileSync(
      join(tool, "package.json"),
      json({ name: S + "/consumer-check", type: "module", version }),
    );
    for (const name of ["keel-check", "keel-link", "keel-unlink"]) {
      const result = runVendored(tool, name, ["--version"], root);
      expect([result.status, result.stdout, result.stderr]).toEqual([0, version + "\n", ""]);
    }
  });

  it("keel-check exits 2 with a next step when the @keel-kit/result it runs on cannot load", () => {
    // As installed in a consumer: the bin resolves its peers from the consumer's node_modules,
    // where @keel-kit/result is a link to a folder that cannot load (a checkout that is not built).
    const root = consumer("pnpm");
    const tool = vendorTool(root);
    const outside = unbuiltCheckout();
    unlinkSync(join(root, "node_modules", S, "result"));
    const linked = join(outside, "packages/result");
    symlinkSync(linked, join(root, "node_modules", S, "result"), "dir");

    const out = runVendored(tool, "keel-check", [], root);
    expect(out.status).toBe(2);
    expect(out.stderr).toContain("keel-check: cannot load the packages it runs on");
    expect(out.stderr).toContain(`node_modules/${S}/result -> ${linked}`);
    expect(out.stderr).toContain("run keel-unlink if keel-link made a link");
    expect(out.stderr).not.toMatch(/^\s+at /m);

    // Run from a workspace package with the root as argument, it names the same link, from there.
    const inner = runVendored(tool, "keel-check", ["../.."], join(root, "apps/web"));
    expect(inner.status).toBe(2);
    expect(inner.stderr).toContain(`../../node_modules/${S}/result -> ${linked}`);
    const link = runVendored(tool, "keel-link", [outside, "result"], join(root, "apps/web"));
    expect(link.status).toBe(2);
    expect(link.stderr).toContain(`../../node_modules/${S}/result -> ${linked}`);
  });

  it("keel-unlink undoes an npm link of @keel-kit/result to a checkout that is not built", () => {
    // npm hoists the bins' peers to the root, so keel-link replaces the very @keel-kit/result the
    // bins load. keel-check then cannot run; keel-unlink and every --help still must.
    const root = consumer("npm");
    const tool = vendorTool(root);
    const entry = join(root, "node_modules", S, "result");
    rmSync(entry, { recursive: true });
    const pkgs = join(import.meta.dirname, "../..");
    mkdirSync(entry);
    cpSync(join(pkgs, "result/package.json"), join(entry, "package.json"));
    buildInto(join(pkgs, "result"), join(entry, "dist"));
    const outside = unbuiltCheckout();

    const link = runVendored(tool, "keel-link", [outside, "result"], root);
    expect([link.status, link.stderr]).toEqual([0, ""]);
    expect(readlinkSync(entry)).toBe(join(outside, "packages/result"));

    const check = runVendored(tool, "keel-check", [], root);
    expect([check.status, check.stderr]).toEqual([
      2,
      expect.stringContaining("run keel-unlink if keel-link made a link"),
    ]);
    for (const name of ["keel-check", "keel-link", "keel-unlink"]) {
      const help = runVendored(tool, name, ["--help"], root);
      expect([help.status, help.stdout]).toEqual([0, expect.stringContaining(`usage: ${name}`)]);
    }

    const undo = runVendored(tool, "keel-unlink", [], root);
    expect([undo.status, undo.stdout, undo.stderr]).toEqual([
      0,
      `restored node_modules/${S}/result\n`,
      "",
    ]);
    expect(lstatSync(entry).isDirectory()).toBe(true);
    expect(existsSync(join(root, LINK_STATE_FILE))).toBe(false);
    expect(runVendored(tool, "keel-check", [], root).status).not.toBe(2);
  });

  it("names the restore by hand when keel-unlink itself cannot load", () => {
    const root = consumer("npm");
    const tool = vendorTool(root);
    unlinkSync(join(root, "node_modules", "yaml"));
    const out = runVendored(tool, "keel-unlink", [], root);
    expect(out.status).toBe(2);
    expect(out.stderr).toContain("keel-unlink: cannot load the packages it runs on");
    expect(out.stderr).toContain(`Undo the link by hand at the repository root`);
    expect(out.stderr).not.toContain("run keel-unlink");
    expect(out.stderr).not.toMatch(/^\s+at /m);
  });
});

/** A keel checkout whose result package is not built: its export target does not exist. */
/**
 * An installed package is compiled JavaScript: Node does not strip types below node_modules. The test
 * compiles the package itself, so it does not depend on a `dist` an earlier build left behind.
 */
function buildInto(pkg: string, outDir: string): void {
  const tsc = join(import.meta.dirname, "../node_modules/.bin/tsc");
  const built = spawnSync(tsc, ["-p", join(pkg, "tsconfig.build.json"), "--outDir", outDir], {
    encoding: "utf8",
  });
  expect([built.status, built.stdout, built.stderr]).toEqual([0, "", ""]);
}

function unbuiltCheckout(): string {
  const keel = writeRepo({
    "package.json": json({ name: "keel-workspace", private: true }),
    "pnpm-workspace.yaml": "packages:\n  - packages/*\n",
    "packages/result/package.json": json({
      name: `${S}/result`,
      type: "module",
      exports: "./dist/index.js",
    }),
  });
  disposers.push(keel.dispose);
  return realpathSync(keel.root);
}

/**
 * Installs consumer-check's source into a consumer, as a package manager would install the package:
 * its bins then resolve @keel-kit/result, zod and yaml from the consumer's node_modules.
 */
function vendorTool(root: string): string {
  const pkg = join(import.meta.dirname, "..");
  const tool = join(root, "vendor/consumer-check");
  cpSync(join(pkg, "src"), join(tool, "src"), { recursive: true });
  cpSync(join(pkg, "package.json"), join(tool, "package.json"));
  for (const dep of ["zod", "yaml"]) {
    symlinkSync(
      realpathSync(join(pkg, "node_modules", dep)),
      join(root, "node_modules", dep),
      "dir",
    );
  }
  return tool;
}

function runVendored(
  tool: string,
  name: string,
  args: readonly string[],
  cwd: string,
): { status: number | null; stdout: string; stderr: string } {
  return spawnSync(process.execPath, [join(tool, `src/bin/${name}.ts`), ...args], {
    cwd,
    encoding: "utf8",
  });
}
