import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { afterAll, describe, expect, it } from "vitest";
import { fingerprintOf } from "../src/fingerprint.ts";

const root = mkdtempSync(join(tmpdir(), "pg-test-fp-"));
let count = 0;
afterAll(() => {
  rmSync(root, { recursive: true, force: true });
});

function folder(): string {
  const dir = join(root, String(++count));
  mkdirSync(dir);
  return dir;
}

function tree(files: Record<string, string>): URL {
  const dir = folder();
  for (const [rel, text] of Object.entries(files)) {
    mkdirSync(join(dir, rel, ".."), { recursive: true });
    writeFileSync(join(dir, rel), text);
  }
  return pathToFileURL(`${dir}/`);
}

describe("fingerprintOf", () => {
  const files = { "0001_a.sql": "create table a ();", "sub/0002_b.sql": "create table b ();" };

  it("depends on the files' names and contents, not on where they are", () => {
    expect(fingerprintOf([tree(files)], {})).toBe(fingerprintOf([tree(files)], {}));
    expect(fingerprintOf([tree(files)], {})).toMatch(/^[0-9a-f]{64}$/);
  });

  it.each([
    ["a changed file", { ...files, "0001_a.sql": "create table a (id int);" }],
    [
      "a renamed file",
      { "0001_z.sql": files["0001_a.sql"], "sub/0002_b.sql": files["sub/0002_b.sql"] },
    ],
    ["an added file", { ...files, "0003_c.sql": "" }],
  ])("changes with %s", (_, changed) => {
    expect(fingerprintOf([tree(changed)], {})).not.toBe(fingerprintOf([tree(files)], {}));
  });

  it("changes with the options that shape the template", () => {
    const dir = tree(files);
    expect(fingerprintOf([dir], { grants: [] })).not.toBe(
      fingerprintOf([dir], { grants: [{ role: "r" }] }),
    );
  });

  it("hashes a single file input by its contents", () => {
    const dir = tree(files);
    const file = new URL("0001_a.sql", dir);
    expect(fingerprintOf([file], {})).toBe(fingerprintOf([new URL("0001_a.sql", tree(files))], {}));
  });

  it("follows a linked file and a linked folder, so a change behind a link changes it", () => {
    const real = folder();
    writeFileSync(join(real, "0001_a.sql"), files["0001_a.sql"]);
    mkdirSync(join(real, "sub"));
    writeFileSync(join(real, "sub", "0002_b.sql"), files["sub/0002_b.sql"]);
    const linked = folder();
    symlinkSync(join(real, "0001_a.sql"), join(linked, "0001_a.sql"));
    symlinkSync(join(real, "sub"), join(linked, "sub"));
    const url = pathToFileURL(`${linked}/`);
    expect(fingerprintOf([url], {})).toBe(fingerprintOf([tree(files)], {}));
    const before = fingerprintOf([url], {});
    writeFileSync(join(real, "0001_a.sql"), "create table a (changed int);");
    expect(fingerprintOf([url], {})).not.toBe(before);
    const middle = fingerprintOf([url], {});
    writeFileSync(join(real, "sub", "0002_b.sql"), "create table b (changed int);");
    expect(fingerprintOf([url], {})).not.toBe(middle);
  });

  it.each([
    [
      "a broken link",
      (dir: string) => symlinkSync(join(dir, "nowhere.sql"), join(dir, "a.sql")),
      /broken link/,
    ],
    [
      "a folder linking back into itself",
      (dir: string) => symlinkSync(dir, join(dir, "loop")),
      /links back/,
    ],
  ])("refuses %s", (_, make, message) => {
    const dir = folder();
    make(dir);
    expect(() => fingerprintOf([pathToFileURL(`${dir}/`)], {})).toThrow(message);
  });

  it("refuses a missing input", () => {
    expect(() => fingerprintOf([new URL("missing/", tree({}))], {})).toThrow(/does not exist/);
  });
});
