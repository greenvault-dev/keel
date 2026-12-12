// The dependency-free leak layer and its command line. Synthetic, invented terms only. Generic offenders are
// assembled at run time so this file scans clean.
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { LEAK_TERM_FAILURE_KINDS, LeakTermFailures, loadLeakTerms } from "../src/leak.ts";
import { eventInputs } from "../src/leak-scan/event.ts";
import { parseArgs } from "../src/leak-scan/main.ts";
import { type LeakTerms, NO_TERMS, selfCheck } from "../src/leak-scan/match.ts";
import { runScan, scanBytes, scanText } from "../src/leak-scan/scan.ts";
import { readLeakTerms } from "../src/leak-scan/terms.ts";

const ENTRY = fileURLToPath(new URL("../src/leak-scan/main.ts", import.meta.url));
const SYNTHETIC = ["b quuxcorp", "b frobnitz-labs", "v zorblax", "v wibble gadget", "t qx"];
const OPTIONS = { required: true, minTerms: 3 };

const encode = (lines: readonly string[], header = "keel-leak-terms/1"): string =>
  Buffer.from([header, ...lines, `end ${lines.length}`].join("\n")).toString("base64");

const terms = (): LeakTerms => {
  const loaded = readLeakTerms({ env: encode(SYNTHETIC) }, OPTIONS);
  if (!loaded.ok) throw new Error(loaded.failure.kind);
  return loaded.terms;
};
const code = (env: string | undefined): string => {
  const loaded = readLeakTerms({ env }, OPTIONS);
  return loaded.ok ? "ok" : loaded.failure.kind;
};

const HOME = ["", "Users", "plantuser", "x"].join("/");

function run(cwd: string, command: string, ...args: string[]): string {
  return execFileSync(command, args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
}

function gitRepo(): string {
  const repo = mkdtempSync(join(tmpdir(), "leak-scan-"));
  run(repo, "git", "init", "-q", "-b", "main");
  run(repo, "git", "config", "user.email", "t@example.com");
  run(repo, "git", "config", "user.name", "t");
  run(repo, "git", "config", "commit.gpgsign", "false");
  return repo;
}

describe("terms, every class counted", () => {
  it("fails closed with the same kinds as loadLeakTerms, and counts every class for minTerms", () => {
    expect(code(undefined)).toBe("absent");
    expect(code("   ")).toBe("absent");
    expect(code("not base64!")).toBe("not_base64");
    expect(code(Buffer.from([0xff, 0xfe, 0xfd]).toString("base64"))).toBe("not_utf8");
    expect(code(encode(SYNTHETIC, "keel-leak-terms/0"))).toBe("header");
    const full = Buffer.from(encode(SYNTHETIC), "base64")
      .toString()
      .replace(/end \d+$/, "end 9");
    expect(code(Buffer.from(full).toString("base64"))).toBe("count");
    expect(code(encode(["x quuxcorp", "v zorblax", "v wibble"]))).toBe("bad_line");
    const cut = Buffer.from(["keel-leak-terms/1", ...SYNTHETIC].join("\n")).toString("base64");
    expect(code(cut)).toBe("end_line");
    expect(code(Buffer.from("keel-leak-terms/1\n").toString("base64"))).toBe("end_line");
    expect(code(encode(["b qux", "v zorblax", "v wibble"]))).toBe("short_term");
    // Three terms of mixed classes meet a minimum of three; one does not.
    expect(code(encode(["b quuxcorp", "v zorblax", "t qx"]))).toBe("ok");
    const below = readLeakTerms({ env: encode(["b quuxcorp"]) }, OPTIONS);
    expect(below.ok ? "ok" : below.failure).toMatchObject({
      kind: "below_minimum",
      found: 1,
      required: 3,
      counted: "terms",
    });
    expect(readLeakTerms({}, { ...OPTIONS, required: false })).toEqual({
      ok: true,
      terms: NO_TERMS,
      present: false,
    });
    // A malformed value fails closed even when the terms are optional.
    expect(readLeakTerms({ env: "not base64!" }, { ...OPTIONS, required: false }).ok).toBe(false);
  });

  it("names the failing line within the decoded value, and never its text", () => {
    // Line 1 is the header and line 2 is blank, so the malformed line is line 4.
    const text = ["keel-leak-terms/1", "", "b quuxcorp", "x zorblax", "end 2"].join("\n");
    const bad = readLeakTerms({ env: Buffer.from(text).toString("base64") }, OPTIONS);
    expect(bad.ok ? "ok" : bad.failure).toMatchObject({ kind: "bad_line", source: "env", line: 4 });
    expect(bad.ok ? "" : bad.failure.message).toMatch(/^line 4 of the decoded environment value /);
    const short = readLeakTerms({ env: encode(["b quuxcorp", "v zor"]) }, OPTIONS);
    expect(short.ok ? "" : short.failure.message).toMatch(/^line 3 of .* under 4 characters/);
    const cut = Buffer.from(["keel-leak-terms/1", "b quuxcorp", "v zorblax"].join("\n"));
    const end = readLeakTerms({ env: cut.toString("base64") }, OPTIONS);
    expect(end.ok ? "" : end.failure.message).toMatch(/end line is missing or malformed/);
    for (const failure of [bad, short, end])
      expect(failure.ok ? "" : failure.failure.message).not.toMatch(/quuxcorp|zor/);
  });

  it("has one failure vocabulary: guards' failure set lists exactly the layer's kinds", () => {
    expect([...LeakTermFailures.kinds].toSorted()).toEqual([...LEAK_TERM_FAILURE_KINDS].toSorted());
    for (const env of ["not base64!", encode(["x quuxcorp"]), encode(["b quuxcorp"])]) {
      const layer = readLeakTerms({ env }, { required: true, minBrandTerms: 2 });
      const guards = loadLeakTerms({ env }, { required: true, minBrandTerms: 2 });
      expect(guards.ok ? "ok" : guards.error.kind).toBe(layer.ok ? "ok" : layer.failure.kind);
    }
  });
});

describe("scanText and scanBytes", () => {
  it("gives a nul finding for a stray NUL and still finds the terms on its line", () => {
    const findings = scanBytes("a.ts", Buffer.from("ok\n\0 quuxcorp and zorblax\n"), terms());
    expect(findings.map((f) => `${f.line}:${f.rule}`)).toEqual([
      "2:nul",
      "2:brand",
      "2:vocabulary",
    ]);
  });

  it("treats a file with many NULs as binary and searches it for brand terms in raw bytes", () => {
    const header = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0xff, 0xfe, ...Buffer.alloc(40)]);
    expect(
      scanBytes("x.png", Buffer.concat([header, Buffer.from("tEXtQUUXCORP")]), terms()),
    ).toEqual([{ where: "x.png", line: 0, rule: "brand" }]);
    expect(
      scanBytes("y.bin", Buffer.concat([header, Buffer.from("QuuxCorp", "utf16le")]), terms()),
    ).toEqual([{ where: "y.bin", line: 0, rule: "brand" }]);
    expect(scanBytes("z.png", header, terms())).toEqual([]);
  });

  it("finds a wide brand term in a binary file at an odd byte offset", () => {
    // An even-length binary header (invalid UTF-8, many NULs), then an odd pad before the wide string.
    const header = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0xff, 0xfe, ...Buffer.alloc(40)]);
    for (const pad of [1, 7, 41]) {
      const bytes = Buffer.concat([header, Buffer.alloc(pad), Buffer.from("QuuxCorp", "utf16le")]);
      expect(scanBytes("x.bin", bytes, terms()), `pad ${pad}`).toEqual([
        { where: "x.bin", line: 0, rule: "brand" },
      ]);
    }
  });

  it("never carries text in a finding", () => {
    for (const finding of scanText("p", `quuxcorp zorblax ${HOME}`, terms()))
      expect(Object.keys(finding).toSorted()).toEqual(["line", "rule", "where"]);
  });

  it("self-checks synthetic terms and the generic classes", () => {
    expect(selfCheck(terms())).toEqual([]);
    expect(selfCheck(NO_TERMS)).toEqual([]);
  });
});

describe("runScan", () => {
  it("withholds a path that matches as path#N", () => {
    const repo = gitRepo();
    try {
      mkdirSync(join(repo, "a"));
      mkdirSync(join(repo, "fixtures", "frobnitz-labs"), { recursive: true });
      writeFileSync(join(repo, "a", "x.ts"), "ok\n");
      writeFileSync(join(repo, "fixtures", "frobnitz-labs", "data.json"), "{}\n");
      run(repo, "git", "add", "-A");
      const outcome = runScan({ root: repo, terms: terms() });
      expect(outcome).toEqual({
        ok: true,
        report: {
          scanned: 2,
          findings: [{ where: "path#2", line: 0, rule: "brand" }],
          withheld: 1,
        },
      });
    } finally {
      rmSync(repo, { recursive: true, force: true });
    }
  });
});

/** The commit selection parseArgs makes of a --range value, or its error. */
function rangeArg(range: string): unknown {
  const args = parseArgs(["--range", range]);
  return "error" in args ? args.error : args.commits;
}

describe("eventInputs and parseArgs", () => {
  it("reads the range and the metadata from pull_request and merge_group payloads", () => {
    const base = "a".repeat(40);
    const head = "b".repeat(40);
    const pr = {
      pull_request: {
        title: "T",
        body: null,
        head: { sha: head, ref: "feature/x" },
        base: { sha: base },
      },
    };
    expect(eventInputs("pull_request", pr)).toEqual({
      range: `${base}..${head}`,
      meta: { "pr-title": "T", "pr-body": "", "pr-branch": "feature/x" },
    });
    expect(eventInputs("merge_group", { merge_group: { base_sha: base, head_sha: head } })).toEqual(
      { range: `${base}..${head}`, meta: {} },
    );
    expect(eventInputs("push", {})).toEqual({ meta: {} });
    expect(eventInputs("merge_group", { merge_group: { base_sha: "--all", head_sha: head } })).toBe(
      "unusable",
    );
  });

  it("skips pnpm's literal --, reads value flags, and rejects the rest", () => {
    const args = parseArgs(["--", "--range", "a..b", "--min-terms", "3", "--terms-optional"]);
    if ("error" in args) throw new Error(args.error);
    expect(args.commits).toEqual({ kind: "range", range: "a..b" });
    expect(args.minTerms).toBe(3);
    expect(args.optional).toBe(true);
    expect("error" in parseArgs(["--range", "--all"])).toBe(true);
    expect("error" in parseArgs(["--bogus"])).toBe(true);
    expect("error" in parseArgs(["--range", "a..b", "--since-remotes", "HEAD"])).toBe(true);
    expect("error" in parseArgs(["--min-files", "many"])).toBe(true);
  });

  it("takes a range only as two named revisions joined by .. or ...", () => {
    expect(rangeArg("v1.2..HEAD~1")).toEqual({ kind: "range", range: "v1.2..HEAD~1" });
    expect(rangeArg("main...feature")).toEqual({ kind: "range", range: "main...feature" });
    for (const bad of ["HEAD", "a..", "..b", "a..b..c", "a....b", "a ..b", "a..-b"])
      expect(rangeArg(bad), bad).toBe(
        "--range takes two revisions joined by .. or ... (see --help)",
      );
  });
});

// End to end on a temporary git repository, through the command line with plain node.

interface Outcome {
  readonly status: number | null;
  readonly stdout: string;
  readonly stderr: string;
}

function scan(repo: string, env: Record<string, string | undefined>, ...args: string[]): Outcome {
  const merged: Record<string, string | undefined> = { ...process.env, ...env };
  for (const key of ["KEEL_LEAK_TERMS", "GITHUB_EVENT_NAME", "GITHUB_EVENT_PATH"])
    if (!(key in env)) delete merged[key];
  const result = spawnSync(process.execPath, [ENTRY, "--root", repo, ...args], {
    env: merged,
    encoding: "utf8",
  });
  return { status: result.status, stdout: result.stdout, stderr: result.stderr };
}

describe("the command line, end to end", () => {
  const secret = encode(SYNTHETIC);
  let repo = "";
  let eventPath = "";
  let base = "";
  let head = "";
  let short = "";

  beforeAll(() => {
    repo = gitRepo();
    eventPath = `${repo}-event.json`;
    mkdirSync(join(repo, "src"));
    writeFileSync(join(repo, "src", "a.ts"), "export const a = 1;\n");
    run(repo, "git", "add", "-A");
    run(repo, "git", "commit", "-qm", "Initial");
    base = run(repo, "git", "rev-parse", "HEAD").trim();
    run(repo, "git", "checkout", "-qb", "feature");
    writeFileSync(join(repo, "src", "b.ts"), 'line one\nconst name = "QuuxCorp";\n');
    writeFileSync(join(repo, "src", "nul.ts"), "ok\n\0stray nul then zorblaxes\n");
    mkdirSync(join(repo, "fixtures", "frobnitz-labs"), { recursive: true });
    writeFileSync(join(repo, "fixtures", "frobnitz-labs", "data.json"), "harmless\n");
    writeFileSync(join(repo, "docs.md"), `path ${HOME}\n`);
    run(repo, "git", "add", "-A");
    run(repo, "git", "commit", "-qm", "Add wibble_gadget support\n\nBody fine");
    head = run(repo, "git", "rev-parse", "HEAD").trim();
    short = run(repo, "git", "rev-parse", "--short", "HEAD").trim();
  });

  afterAll(() => {
    rmSync(repo, { recursive: true, force: true });
    rmSync(eventPath, { force: true });
  });

  it("is clean on a clean tree and range, and fails closed when misconfigured", () => {
    const cleanRepo = gitRepo();
    try {
      writeFileSync(join(cleanRepo, "a.ts"), "export const a = 1;\n");
      run(cleanRepo, "git", "add", "-A");
      run(cleanRepo, "git", "commit", "-qm", "Initial");
      const first = run(cleanRepo, "git", "rev-parse", "HEAD").trim();
      const clean = scan(
        cleanRepo,
        { KEEL_LEAK_TERMS: secret },
        "--min-terms",
        "3",
        "--range",
        `${first}..HEAD`,
      );
      expect(clean.status, clean.stderr).toBe(0);
      expect(clean.stdout).toMatch(
        /^leak-scan: clean, 1 files, commit messages; rules: generic and terms\n$/,
      );
    } finally {
      rmSync(cleanRepo, { recursive: true, force: true });
    }
    const absent = scan(repo, {});
    expect(absent.status).toBe(2);
    expect(absent.stderr).toBe(
      "leak-scan: KEEL_LEAK_TERMS unusable: absent: the variable is not set or is empty (--terms-optional runs the generic rules only)\n",
    );
    const malformed = scan(repo, { KEEL_LEAK_TERMS: "not base64!" });
    expect(malformed.stderr).toBe(
      "leak-scan: KEEL_LEAK_TERMS unusable: not_base64: the environment value is not one base64 line\n",
    );
    // Below the asked minimum, over every class.
    const below = scan(repo, { KEEL_LEAK_TERMS: secret }, "--min-terms", "99");
    expect(below.status).toBe(2);
    expect(below.stderr).toBe(
      "leak-scan: KEEL_LEAK_TERMS unusable: below_minimum: it holds 5 term(s), and --min-terms asks for at least 99\n",
    );
    expect(scan(repo, { KEEL_LEAK_TERMS: secret }, "--min-files", "99").status).toBe(2);
  });

  it("names the line of a malformed list and a missing end line, never their text", () => {
    const list = ["keel-leak-terms/1", "b quuxcorp", "zorblax", "end 2"].join("\n");
    const bad = scan(repo, { KEEL_LEAK_TERMS: Buffer.from(list).toString("base64") });
    expect(bad.status).toBe(2);
    expect(bad.stderr).toBe(
      'leak-scan: KEEL_LEAK_TERMS unusable: bad_line: line 3 of the decoded environment value is not a term line ("b", "v" or "t", a space, then the term; comments are not allowed)\n',
    );
    const cut = ["keel-leak-terms/1", "b quuxcorp", "v zorblax"].join("\n");
    const end = scan(repo, { KEEL_LEAK_TERMS: Buffer.from(cut).toString("base64") });
    expect(end.status).toBe(2);
    expect(end.stderr).toMatch(/^leak-scan: KEEL_LEAK_TERMS unusable: end_line: the last line /);
    for (const outcome of [bad, end])
      expect((outcome.stdout + outcome.stderr).toLowerCase()).not.toMatch(/quuxcorp|zorblax/);
  });

  it("tells a missing root, a non-repository and unknown revisions apart, naming the flag only", () => {
    const outside = mkdtempSync(join(tmpdir(), "leak-scan-plain-"));
    // No repository above the scratch folder may count, whatever TMPDIR is.
    const env = { KEEL_LEAK_TERMS: secret, GIT_CEILING_DIRECTORIES: tmpdir() };
    const unknown = "f".repeat(40);
    try {
      const cases: [string[], string][] = [
        [["--root", join(repo, "missing")], "--root does not name a directory"],
        [
          ["--root", outside],
          "the directory to scan (--root, or the current directory) is not inside a git repository",
        ],
        [["--rev", "no-such-branch"], "--rev names no commit in this repository"],
        [
          ["--range", `${base}..${unknown}`],
          "--range names a revision this repository does not have",
        ],
        [
          ["--since-remotes", "no-such-branch"],
          "--since-remotes names no commit in this repository",
        ],
        [["--range", "HEAD"], "--range takes two revisions joined by .. or ... (see --help)"],
      ];
      for (const [args, message] of cases) {
        const outcome = scan(repo, env, "--min-terms", "3", ...args);
        expect(outcome.status, args.join(" ")).toBe(2);
        expect(outcome.stderr, args.join(" ")).toBe(`leak-scan: ${message}\n`);
        expect(outcome.stdout).toBe("");
      }
      // A symmetric range is a range.
      const symmetric = scan(repo, env, "--min-terms", "3", "--range", `${base}...${head}`);
      expect(symmetric.status, symmetric.stderr).toBe(1);
      expect(symmetric.stdout).toContain(`commit ${short}:1 vocabulary`);
    } finally {
      rmSync(outside, { recursive: true, force: true });
    }
  });

  it("reports the tree, the range and the pull request's texts by location and class only", () => {
    writeFileSync(
      eventPath,
      JSON.stringify({
        pull_request: {
          title: "Ship Zorblax helper",
          body: "ok\nmentions quuxcorp",
          head: { ref: "feature/qx-thing", sha: head },
          base: { sha: base },
        },
      }),
    );
    const pr = scan(
      repo,
      { KEEL_LEAK_TERMS: secret, GITHUB_EVENT_NAME: "pull_request", GITHUB_EVENT_PATH: eventPath },
      "--min-terms",
      "3",
    );
    expect(pr.status, pr.stderr).toBe(1);
    const lines = pr.stdout.trimEnd().split("\n");
    expect(lines.slice(0, -1)).toEqual([
      "docs.md:1 home-path",
      "path#2:0 brand",
      "src/b.ts:2 brand",
      "src/nul.ts:2 nul",
      "src/nul.ts:2 vocabulary",
      `commit ${short}:1 vocabulary`,
      "pr-title:1 vocabulary",
      "pr-body:2 brand",
      "pr-branch:1 token",
    ]);
    expect(lines.at(-1)).toMatch(
      /^leak-scan: 9 finding\(s\), 1 path\(s\) withheld; text not shown;/,
    );
    for (const word of ["quuxcorp", "zorblax", "frobnitz", "wibble", "plantuser"])
      expect((pr.stdout + pr.stderr).toLowerCase(), "output carries no scanned text").not.toContain(
        word,
      );

    const fork = scan(
      repo,
      { GITHUB_EVENT_NAME: "pull_request", GITHUB_EVENT_PATH: eventPath },
      "--terms-optional",
    );
    expect(fork.status).toBe(1);
    expect(fork.stdout.trimEnd().split("\n").slice(0, -1)).toEqual([
      "docs.md:1 home-path",
      "src/nul.ts:2 nul",
    ]);
    expect(fork.stdout).toMatch(/rules: generic only \(leak terms not loaded\)/);
  });

  it("reads a merge_group range, and fails closed on an unusable payload", () => {
    writeFileSync(eventPath, JSON.stringify({ merge_group: { base_sha: base, head_sha: head } }));
    const group = scan(
      repo,
      { KEEL_LEAK_TERMS: secret, GITHUB_EVENT_NAME: "merge_group", GITHUB_EVENT_PATH: eventPath },
      "--min-terms",
      "3",
    );
    expect(group.status).toBe(1);
    expect(group.stdout).toContain(`commit ${short}:1 vocabulary`);
    expect(group.stdout).not.toContain("pr-title");

    // A base this clone does not have, as in a shallow checkout.
    writeFileSync(
      eventPath,
      JSON.stringify({ merge_group: { base_sha: "f".repeat(40), head_sha: head } }),
    );
    const shallow = scan(
      repo,
      { KEEL_LEAK_TERMS: secret, GITHUB_EVENT_NAME: "merge_group", GITHUB_EVENT_PATH: eventPath },
      "--min-terms",
      "3",
    );
    expect(shallow.status).toBe(2);
    expect(shallow.stderr).toBe(
      "leak-scan: the event's commit range names a commit this clone does not have (fetch more history)\n",
    );

    writeFileSync(eventPath, "{ not json");
    const broken = scan(
      repo,
      { KEEL_LEAK_TERMS: secret, GITHUB_EVENT_NAME: "merge_group", GITHUB_EVENT_PATH: eventPath },
      "--min-terms",
      "3",
    );
    expect(broken.status).toBe(2);
    expect(broken.stderr).toBe("leak-scan: event payload unusable\n");
  });

  it("scans a commit's tree with --rev and the commits on no remote with --since-remotes", () => {
    // --rev scans the committed tree, not the working tree: the base commit is clean.
    const rev = scan(repo, { KEEL_LEAK_TERMS: secret }, "--min-terms", "3", "--rev", base);
    expect(rev.status, rev.stdout).toBe(0);
    const revHead = scan(
      repo,
      { KEEL_LEAK_TERMS: secret },
      "--min-terms",
      "3",
      "--rev",
      head,
      "--since-remotes",
      head,
    );
    expect(revHead.status).toBe(1);
    expect(revHead.stdout).toContain("path#2:0 brand");
    expect(revHead.stdout).toContain(`commit ${short}:1 vocabulary`);
  });
});
