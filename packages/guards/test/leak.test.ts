// Synthetic, invented terms only. Generic offenders are assembled at run time so this file scans clean.
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gzipSync } from "node:zlib";
import { tar } from "@keel-kit/base/testing/tar";
import { afterEach, describe, expect, it } from "vitest";
import {
  type LeakTerms,
  leakRule,
  loadLeakTerms,
  scanCommitMessages,
  scanTarball,
} from "../src/leak.ts";
import { scanLine, selfCheck } from "../src/leak-scan/match.ts";

const SYNTHETIC = ["b quuxcorp", "b frobnitz-labs", "v zorblax", "v wibble gadget", "t qx"];
const OPTIONS = { required: true, minBrandTerms: 2 };
const encode = (lines: readonly string[], header = "keel-leak-terms/1"): string =>
  Buffer.from([header, ...lines, `end ${lines.length}`].join("\n")).toString("base64");

const terms = (): LeakTerms => {
  const loaded = loadLeakTerms({ env: encode(SYNTHETIC) }, OPTIONS);
  if (!loaded.ok) throw new Error(loaded.error.kind);
  return loaded.value;
};
const code = (env: string | undefined): string => {
  const loaded = loadLeakTerms({ env }, OPTIONS);
  return loaded.ok ? "ok" : loaded.error.kind;
};

const HOME = ["", "Users", "plantuser", "x"].join("/");
const EMAIL = ["someone", "somewhere.test"].join("@");
const KEY = ["-----BEGIN", "OPENSSH", "PRIVATE", "KEY-----"].join(" ");
const TOKEN = ["npm", "b".repeat(36)].join("_");
/** Filler of a given length, so token-shaped test data is assembled at run time. */
const fill = (n: number, alphabet = "aB3dE5gH7k"): string =>
  Array.from({ length: n }, (_, i) => alphabet.charAt(i % alphabet.length)).join("");
const upper = (n: number): string => fill(n, "AB3DE5GH7K");

let scratch = "";
afterEach(() => {
  if (scratch !== "") rmSync(scratch, { recursive: true, force: true });
  scratch = "";
});
const tempDir = (): string => {
  scratch = mkdtempSync(join(tmpdir(), "guards-leak-"));
  return scratch;
};

describe("loadLeakTerms", () => {
  it("loads brand, vocabulary and token terms from the envelope", () => {
    expect(terms()).toEqual({
      brand: ["quuxcorp", "frobnitz-labs"],
      vocabulary: ["zorblax", "wibble gadget"],
      token: ["qx"],
    });
  });

  it("fails closed, by kind only", () => {
    expect(code(undefined)).toBe("absent");
    expect(code("   ")).toBe("absent");
    expect(code("not base64!")).toBe("not_base64");
    expect(code(Buffer.from([0xff, 0xfe, 0xfd]).toString("base64"))).toBe("not_utf8");
    expect(code(encode(SYNTHETIC, "keel-leak-terms/0"))).toBe("header");
    expect(
      code(Buffer.from(["keel-leak-terms/1", ...SYNTHETIC, "end 9"].join("\n")).toString("base64")),
    ).toBe("count");
    expect(
      code(Buffer.from(["keel-leak-terms/1", ...SYNTHETIC].join("\n")).toString("base64")),
    ).toBe("end_line");
    expect(code(encode(["x quuxcorp", "b frobnitz-labs"]))).toBe("bad_line");
    expect(code(encode(["b qux", "b frobnitz-labs"]))).toBe("short_term");
    expect(code(encode(["b quuxcorp", "v zorblax"]))).toBe("below_minimum");
    // A vocabulary term that normalisation cannot produce misses its own plant.
    expect(selfCheck({ brand: [], vocabulary: ["ab-cd"], token: [] })).toEqual(["vocabulary"]);
  });

  it("returns empty terms when optional and absent, and still fails a malformed value", () => {
    expect(loadLeakTerms({}, { required: false, minBrandTerms: 2 })).toEqual({
      ok: true,
      value: { brand: [], vocabulary: [], token: [] },
    });
    expect(loadLeakTerms({ env: "not base64!" }, { required: false, minBrandTerms: 0 }).ok).toBe(
      false,
    );
  });

  it("uses the environment value when the optional local file does not exist", () => {
    const dir = tempDir();
    const env = encode(["b quuxcorp", "b frobnitz-labs"]);
    expect(loadLeakTerms({ env, file: join(dir, "nope") }, OPTIONS)).toEqual({
      ok: true,
      value: { brand: ["quuxcorp", "frobnitz-labs"], vocabulary: [], token: [] },
    });
    // With neither, a required load is absent, not unreadable.
    const neither = loadLeakTerms({ file: join(dir, "nope") }, OPTIONS);
    expect(neither.ok ? "ok" : neither.error.kind).toBe("absent");
    // A file that exists but cannot be read as a file still fails closed.
    const folder = loadLeakTerms({ env, file: dir }, OPTIONS);
    expect(folder.ok ? "ok" : folder.error).toMatchObject({ kind: "unreadable", source: "file" });
  });

  it("reports a malformed envelope line before a count mismatch, and says what the count counted", () => {
    const text = ["keel-leak-terms/1", "# names", "b quuxcorp", "end 1"].join("\n");
    const loaded = loadLeakTerms({ env: Buffer.from(text).toString("base64") }, OPTIONS);
    expect(loaded.ok ? "ok" : loaded.error).toMatchObject({
      kind: "bad_line",
      source: "env",
      line: 2,
    });
    const counted = loadLeakTerms(
      {
        env: Buffer.from(["keel-leak-terms/1", ...SYNTHETIC, "", "end 9"].join("\n")).toString(
          "base64",
        ),
      },
      OPTIONS,
    );
    expect(counted.ok ? "ok" : counted.error.message).toBe(
      "the end line of the decoded environment value says 9, but 5 non-blank line(s) stand between the header and the end line",
    );
  });

  it("reads an untracked envelope file and a committed vocabulary file, which refuses brand lines", () => {
    const dir = tempDir();
    writeFileSync(
      join(dir, "terms"),
      ["keel-leak-terms/1", "b quuxcorp", "b frobnitz-labs", "end 2"].join("\n"),
    );
    writeFileSync(join(dir, "vocab"), "# words\nv zorblax\n\nt qx\n");
    writeFileSync(join(dir, "bad-vocab"), "b quuxcorp\n");
    const both = loadLeakTerms(
      { file: join(dir, "terms"), vocabularyFile: join(dir, "vocab") },
      OPTIONS,
    );
    expect(both).toEqual({
      ok: true,
      value: { brand: ["quuxcorp", "frobnitz-labs"], vocabulary: ["zorblax"], token: ["qx"] },
    });
    const bad = loadLeakTerms(
      { file: join(dir, "terms"), vocabularyFile: join(dir, "bad-vocab") },
      OPTIONS,
    );
    expect(bad.ok ? "ok" : bad.error).toMatchObject({
      kind: "bad_line",
      source: "vocabularyFile",
      line: 1,
    });
    const missing = loadLeakTerms({ vocabularyFile: join(dir, "nope") }, OPTIONS);
    expect(missing.ok ? "ok" : missing.error).toMatchObject({
      kind: "unreadable",
      source: "vocabularyFile",
    });
  });
});

const map = (fields: Record<string, unknown>): string => JSON.stringify({ version: 3, ...fields });

describe("scanLine", () => {
  it("matches brand as a case-insensitive substring that leak-ok never exempts", () => {
    expect(scanLine("const x = 'MyQuuxCorpApi'", terms())).toEqual(["brand"]);
    expect(scanLine("quuxcorp // leak-ok: quoting", terms())).toEqual(["brand"]);
  });

  it("matches vocabulary as a token prefix across case and separators", () => {
    expect(scanLine("zorblaxes here", terms())).toEqual(["vocabulary"]);
    expect(scanLine("theZorblax", terms())).toEqual(["vocabulary"]);
    expect(scanLine("WibbleGadget and wibble_gadget", terms())).toEqual(["vocabulary"]);
    expect(scanLine("unzorblax", terms())).toEqual([]);
  });

  it("splits an acronym from the word after it", () => {
    expect(scanLine("const APIZorblaxClient = 1;", terms())).toEqual(["vocabulary"]);
    expect(scanLine("type HTTPQx = 1;", terms())).toEqual(["token"]);
    expect(scanLine("class HTTPWibbleGadget {}", terms())).toEqual(["vocabulary"]);
  });

  it("exempts vocabulary and generic classes on a leak-ok line with a reason", () => {
    expect(scanLine("zorblax // leak-ok: a neutral word in a test", terms())).toEqual([]);
    expect(scanLine(`${EMAIL} <!-- leak-ok: a published contact -->`, terms())).toEqual([]);
    expect(scanLine("zorblax // leak-ok:", terms())).toEqual(["vocabulary"]);
    expect(scanLine("zorblax # leak-ok: shell comment", terms())).toEqual([]);
    expect(scanLine("zorblax /* leak-ok: block comment */", terms())).toEqual([]);
  });

  it("exempts nothing when the marker is not in a comment", () => {
    expect(scanLine('const s = "leak-ok: x zorblax";', terms())).toEqual(["vocabulary"]);
    expect(scanLine(`${EMAIL} leak-ok: a published contact`, terms())).toEqual(["email"]);
  });

  it("exempts nothing when the comment opener sits inside a string, template or regex literal", () => {
    expect(scanLine('const s = "// leak-ok: r"; zorblax', terms())).toEqual(["vocabulary"]);
    expect(scanLine('const s = "#leak-ok: r"; zorblax', terms())).toEqual(["vocabulary"]);
    expect(scanLine("const s = '# leak-ok: r'; zorblax", terms())).toEqual(["vocabulary"]);
    expect(scanLine("const s = `# leak-ok: r`; zorblax", terms())).toEqual(["vocabulary"]);
    expect(scanLine("const r = /#leak-ok: r/; zorblax", terms())).toEqual(["vocabulary"]);
    expect(scanLine("const r = /[/]# leak-ok: r/; zorblax", terms())).toEqual(["vocabulary"]);
    expect(scanLine("x.#leak-ok: r zorblax", terms())).toEqual(["vocabulary"]);
    expect(scanLine(`see https://x.test/#leak-ok: r ${EMAIL}`, terms())).toEqual(["email"]);
  });

  it("counts the marker after the literals on its line are closed", () => {
    expect(scanLine('const s = "a"; zorblax // leak-ok: after the string', terms())).toEqual([]);
    expect(scanLine("it's zorblax # leak-ok: an apostrophe is not a quote", terms())).toEqual([]);
    expect(scanLine("a = b / c; zorblax // leak-ok: a division is not a regex", terms())).toEqual(
      [],
    );
    expect(scanLine("/* x */ zorblax /* leak-ok: second block */", terms())).toEqual([]);
  });

  it("matches token terms as whole tokens only", () => {
    expect(scanLine("a qx-b", terms())).toEqual(["token"]);
    expect(scanLine("qxy aqx", terms())).toEqual([]);
  });

  it("runs the generic classes without terms and allows the documented placeholders", () => {
    const none: LeakTerms = { brand: [], vocabulary: [], token: [] };
    expect(scanLine(HOME, none)).toEqual(["home-path"]);
    expect(scanLine(EMAIL, none)).toEqual(["email"]);
    expect(scanLine(KEY, none)).toEqual(["private-key"]);
    expect(scanLine(TOKEN, none)).toEqual(["credential"]);
    for (const line of [
      "/Users/<name>/x",
      "/home/runner/work",
      "/Users/$USER/x",
      "a@example.com",
      "b@mail.example.org",
      "c@users.noreply.github.com",
      "git@github.com:o/r.git",
      "git@github.com:owner/repo.git",
      "https://api.github.com/users/octocat",
      "pnpm add @scope/pkg@1.2.3",
      ["", "Users", "Shared", "x"].join("/"), // the shared folder: built at run time, older scanners flag it
      "/home/user/x",
      "/Users/me",
    ]) {
      expect(scanLine(line, none), line).toEqual([]);
    }
  });

  it("detects each documented credential shape, and leaves near misses alone", () => {
    const none: LeakTerms = { brand: [], vocabulary: [], token: [] };
    const shapes = [
      ["ghp", fill(36)].join("_"),
      ["gho", fill(36)].join("_"),
      ["ghs", fill(36)].join("_"),
      ["github", "pat", fill(82)].join("_"),
      ["glpat", fill(20)].join("-"),
      ["npm", fill(36)].join("_"),
      ["AKIA", upper(16)].join(""),
      ["ASIA", upper(16)].join(""),
      ["xoxb", "1234567890", fill(24)].join("-"),
      ["sk", "live", fill(24)].join("_"),
      ["rk", "live", fill(24)].join("_"),
      ["AIza", fill(35)].join(""),
      ["sk", "ant", "api03", `${fill(93)}AA`].join("-"),
      ["sk", "proj", fill(120)].join("-"),
      ["sk", "svcacct", fill(60)].join("-"),
    ];
    for (const shape of shapes) {
      expect(scanLine(`const t = "${shape}";`, none), shape.slice(0, 8)).toEqual(["credential"]);
      expect(scanLine(`Authorization: Bearer ${shape}`, none), shape.slice(0, 8)).toEqual([
        "credential",
      ]);
    }
    for (const miss of [
      ["ghp", fill(20)].join("_"), // too short
      ["sk", "test", fill(24)].join("_"), // a test-mode key
      ["sk", fill(48)].join("-"), // the generic prefix: too wide to be precise
      ["AIza", fill(34)].join(""), // one short
      ["AIza", fill(36)].join(""), // one long
      ["x", "ghp", fill(36)].join("_"), // inside a longer word
      ["glpat", fill(12)].join("-"),
    ]) {
      expect(scanLine(miss, none), miss.slice(0, 8)).toEqual([]);
    }
  });

  it("detects a credential next to a hyphen, as a word boundary would", () => {
    const none: LeakTerms = { brand: [], vocabulary: [], token: [] };
    for (const line of [
      ["token", ["ghp", fill(36)].join("_")].join("-"),
      [["ghp", fill(36)].join("_"), "x"].join("-"),
      ["id", ["AKIA", upper(16)].join("")].join("-"),
      [["npm", fill(36)].join("_"), "1"].join("-"),
      ["key", ["AIza", fill(35)].join("")].join("-"),
      ["key", ["glpat", fill(20)].join("-")].join("-"),
    ]) {
      expect(scanLine(line, none), line.slice(0, 10)).toEqual(["credential"]);
    }
  });

  it("never lets a leak-ok comment silence a credential or a private key", () => {
    const none: LeakTerms = { brand: [], vocabulary: [], token: [] };
    expect(scanLine(`const t = "${TOKEN}"; // leak-ok: fixture`, none)).toEqual(["credential"]);
    expect(scanLine(`${KEY} # leak-ok: fixture`, none)).toEqual(["private-key"]);
    expect(scanLine(`${KEY} zorblax <!-- leak-ok: fixture -->`, terms())).toEqual(["private-key"]);
    // Home paths and emails stay exemptable.
    expect(scanLine(`${HOME} // leak-ok: a documented path`, none)).toEqual([]);
  });

  it("allows a placeholder only as the whole account name", () => {
    const none: LeakTerms = { brand: [], vocabulary: [], token: [] };
    for (const account of ["me-jdoe", "user.jdoe", "foo-bar", "runner2"]) {
      const line = ["", "home", account, "x"].join("/");
      expect(scanLine(line, none), line).toEqual(["home-path"]);
    }
  });

  it("blanks integrity hashes, and still catches the same term outside one", () => {
    const hash = `sha512-${"A".repeat(20)}QuuxCorp${"b".repeat(20)}zorblax/qx+==`;
    expect(scanLine(`integrity: ${hash}`, terms())).toEqual([]);
    expect(scanLine(`integrity: ${hash}, tarball: quuxcorp`, terms())).toEqual(["brand"]);
    expect(scanLine(`    resolution: {integrity: ${hash}}`, terms())).toEqual([]);
    expect(scanLine(`    resolution: {integrity: ${hash}, tarball: quuxcorp}`, terms())).toEqual([
      "brand",
    ]);
  });

  it("blanks the positions of a source map, and still scans its paths, names and sources", () => {
    // The third group reads as four numbers and, once normalised, as a listed token.
    const mappings = "AAAA;AACA,+QX/AA";
    expect(scanLine(`"positions":"${mappings}"`, terms())).toEqual(["token"]);
    expect(scanLine(map({ sources: ["../src/a.ts"], names: [], mappings }), terms())).toEqual([]);
    for (const fields of [
      { sources: ["../qx/a.ts"], mappings },
      { names: ["quuxcorp"], mappings },
      { sourcesContent: ["const zorblax = 1"], mappings },
      // Words in the field that do not read as positions are text, not a map.
      { mappings: "quuxcorp" },
    ])
      expect(scanLine(map(fields), terms()), JSON.stringify(fields)).not.toEqual([]);
  });

  it("exempts only the publisher strings it is given", () => {
    const rule = leakRule(
      { brand: ["frobnitz"], vocabulary: [], token: [] },
      { exempt: ["Frobnitz Press"] },
    );
    expect(
      rule
        .scan({ path: "LICENSE", text: "Copyright Frobnitz Press\nby frobnitz\n" })
        .map((h) => h.line),
    ).toEqual([2]);
  });
});

describe("leakRule", () => {
  it("reports the class, never the matched text, and finds brand terms in raw binary bytes", () => {
    const rule = leakRule(terms());
    const hits = rule.scan({ path: "a.md", text: `quuxcorp zorblax ${HOME}` });
    expect(hits.map((h) => h.snippet)).toEqual(["brand", "vocabulary", "home-path"]);
    const bytes = Buffer.concat([Buffer.alloc(40), Buffer.from("QuuxCorp", "utf16le")]);
    expect(rule.scanBinary?.("x.bin", bytes)).toEqual([{ line: 0, snippet: "brand" }]);
    expect(rule.scanBinary?.("x.bin", Buffer.alloc(40))).toEqual([]);
  });

  it("finds a wide brand term at an odd byte offset", () => {
    const rule = leakRule(terms());
    for (const pad of [1, 7, 41]) {
      const bytes = Buffer.concat([Buffer.alloc(pad), Buffer.from("QuuxCorp", "utf16le")]);
      expect(rule.scanBinary?.("x.bin", bytes), `pad ${pad}`).toEqual([
        { line: 0, snippet: "brand" },
      ]);
    }
  });
});

describe("scanTarball and scanCommitMessages", () => {
  it("scans every entry of a packed tarball, its paths included", async () => {
    const dir = tempDir();
    const tgz = join(dir, "pkg-1.0.0.tgz");
    writeFileSync(
      tgz,
      gzipSync(
        tar({
          "package/README.md": "fine\nthe zorblax helper\n",
          "package/quuxcorp.js": "ok",
          "package/ok.js": "ok",
        }),
      ),
    );
    const report = await scanTarball(tgz, terms());
    expect(report.scanned).toBe(3);
    expect(report.findings.map((f) => `${f.path}:${f.line} ${f.snippet}`)).toEqual([
      "pkg-1.0.0.tgz:package/README.md:2 vocabulary",
      "path#2:0 brand",
    ]);
    writeFileSync(join(dir, "broken.tgz"), "not gzip");
    expect((await scanTarball(join(dir, "broken.tgz"), terms())).transient).toBe(true);
  });

  it("scans the commit messages of a range", () => {
    const repo = tempDir();
    const git = (...args: string[]): string =>
      execFileSync("git", ["-C", repo, ...args], { encoding: "utf8" });
    git("init", "-q");
    git("config", "user.email", "t@example.com");
    git("config", "user.name", "t");
    git("config", "commit.gpgsign", "false");
    git("commit", "-q", "--allow-empty", "-m", "Initial");
    git("commit", "-q", "--allow-empty", "-m", "Add wibble_gadget support\n\nBody fine");
    const report = scanCommitMessages(repo, "HEAD~1..HEAD", terms());
    expect(report.scanned).toBe(1);
    expect(report.findings.map((f) => `${f.line} ${f.snippet}`)).toEqual(["1 vocabulary"]);
    expect(scanCommitMessages(repo, "--all", terms()).transient).toBe(true);
    // git runs with the environment it is given: a GIT_DIR that is no repository makes the read fail.
    const elsewhere = { PATH: process.env["PATH"], GIT_DIR: join(repo, "no-such-dir") };
    expect(scanCommitMessages(repo, "HEAD~1..HEAD", terms(), { env: elsewhere }).transient).toBe(
      true,
    );
  });
});
