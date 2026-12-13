import { spawnSync } from "node:child_process";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { runInNewContext } from "node:vm";
import { describe, expect, it } from "vitest";
import {
  ANALYZE_PY,
  CALIBRATION_PAGE_DIR,
  HARNESS,
  HARNESS_DIR,
  HARNESS_OPS,
  parseScript,
} from "../src/index.ts";

const read = (...p: string[]) => readFileSync(join(...p), "utf8");
const swift = read(HARNESS_DIR, "UITests", "ScriptTests.swift");
const pip = read(HARNESS_DIR, "Host", "PipClock.swift");
const app = read(HARNESS_DIR, "Host", "App.swift");
const spec = read(HARNESS_DIR, HARNESS.spec);
const analyze = readFileSync(ANALYZE_PY, "utf8");

function files(dir: string): string[] {
  return readdirSync(dir).flatMap((n) => {
    const p = join(dir, n);
    return statSync(p).isDirectory() ? files(p) : [p];
  });
}

/** The `case "x":` labels of one Swift function body. */
function caseLabels(source: string, fn: string, next: string): string[] {
  const body = source.slice(
    source.indexOf(`func ${fn}`),
    source.indexOf(next, source.indexOf(`func ${fn}`)),
  );
  return [...body.matchAll(/case ((?:"[^"]+"(?:, )?)+):/g)].flatMap((m) =>
    [...(m[1] ?? "").matchAll(/"([^"]+)"/g)].map((x) => x[1] ?? ""),
  );
}

describe("asset paths", () => {
  it.each([
    ["HARNESS_DIR", HARNESS_DIR, "project.yml"],
    ["CALIBRATION_PAGE_DIR", CALIBRATION_PAGE_DIR, "index.html"],
  ])("%s holds %s", (_, dir, file) => {
    expect(statSync(join(dir, file)).isFile()).toBe(true);
  });

  it("ANALYZE_PY is the uv script", () => {
    expect(analyze.startsWith("#!/usr/bin/env -S uv run --script\n# /// script\n")).toBe(true);
  });
});

describe("the parser and the runner agree", () => {
  it("on the op list", () => {
    expect(caseLabels(swift, "testScript", 'log("script done")')).toEqual([...HARNESS_OPS]);
  });

  it("on the path segments", () => {
    expect(caseLabels(swift, "runPath", "let lift").toSorted()).toEqual(
      ["H", "M", "e", "h", "m", "shots", "trees"].toSorted(),
    );
    const r = parseScript(
      "guard com.example.app ; path 1,2 m:1,2,0.1 e:1,2,0.1 M:1,2,0.1 h:0.1 H:0.1 shots:0.1 trees:0.1",
    );
    expect(r.errors).toEqual([]);
  });

  it("on the separator and the script variable", () => {
    expect(swift).toContain('components(separatedBy: " ; ")');
    expect(swift).toContain('split(separator: " ")');
    expect(HARNESS.scriptEnv).toBe(`TEST_RUNNER_${/environment\["(\w+)"\]/.exec(swift)?.[1]}`);
    expect(swift).toContain(`"${HARNESS.logPrefix} %.3f "`);
  });

  it("every op that lands input checks the guard first", () => {
    for (const op of [
      "tap",
      "press",
      "drag",
      "tapid",
      "taplabel",
      "type",
      "tapcontains",
      "pinch",
    ]) {
      expect(swift, op).toMatch(new RegExp(`case "${op}": checkGuard\\(\\)`));
    }
    expect(swift).toMatch(/func runPath\([^)]*\) \{\n\s+checkGuard\(\)/);
  });

  it("the clock command taps the host's own buttons", () => {
    expect(app).toContain('.accessibilityIdentifier("startPip")');
    expect(app).toContain('.accessibilityIdentifier("stopPip")');
    expect(swift).toContain('"stopPip" : "startPip"');
  });
});

/** An integer constant of analyze.py. */
function py(name: string): number {
  return Number(new RegExp(`^${name} = (\\d+)$`, "m").exec(analyze)?.[1]);
}

describe("the tile geometry is one fact", () => {
  it("analyze.py draws the same tile as PipClock.swift", () => {
    const wh = /let W = (\d+), H = (\d+)/.exec(pip);
    const bar = /for xx in x\.\.<\(x \+ (\d+)\)/.exec(pip);
    const travel = /Double\(W - (\d+)\)/.exec(pip);
    expect([py("TILE_W_PX"), py("TILE_H_PX"), py("BAR_PX")]).toEqual([
      Number(wh?.[1]),
      Number(wh?.[2]),
      Number(bar?.[1]),
    ]);
    expect(Number(travel?.[1])).toBe(py("BAR_PX"));
  });
});

describe("the project spec", () => {
  it("takes the bundle prefix and the team from the environment only", () => {
    expect(spec).toContain(`bundleIdPrefix: \${${HARNESS.env.bundlePrefix}}`);
    expect(spec).toContain(`DEVELOPMENT_TEAM: \${${HARNESS.env.team}}`);
    expect(spec).toContain(
      `PRODUCT_BUNDLE_IDENTIFIER: \${${HARNESS.env.bundlePrefix}}${HARNESS.bundleSuffix.host}`,
    );
    expect(spec).toContain(
      `PRODUCT_BUNDLE_IDENTIFIER: \${${HARNESS.env.bundlePrefix}}${HARNESS.bundleSuffix.uitests}`,
    );
    expect(spec).toMatch(new RegExp(`^name: ${HARNESS.scheme}$`, "m"));
    expect(spec).toMatch(new RegExp(`^  ${HARNESS.scheme}:$`, "m"));
    expect(spec).toMatch(new RegExp(`^  ${HARNESS.hostTarget}:$`, "m"));
    expect(spec).toMatch(new RegExp(`^  ${HARNESS.testTarget}:$`, "m"));
  });

  // xcodegen leaves an unset variable empty without a word; the host's pre-build script stops the
  // build instead. It runs here with the build settings xcodebuild gives it.
  const check = /- name: Check bundle prefix and team\n[\s\S]*?script: \|\n((?: {10}.*\n)+)/.exec(
    spec,
  );
  const runCheck = (settings: Record<string, string>) =>
    spawnSync("/bin/sh", ["-c", (check?.[1] ?? "exit 99").replace(/^ {10}/gm, "")], {
      env: { PATH: process.env.PATH ?? "", ...settings },
      encoding: "utf8",
    });

  it.each([
    [{ PRODUCT_BUNDLE_IDENTIFIER: ".host", DEVELOPMENT_TEAM: "" }, HARNESS.env.bundlePrefix],
    [
      { PRODUCT_BUNDLE_IDENTIFIER: ".host", DEVELOPMENT_TEAM: "ABCDE12345" },
      HARNESS.env.bundlePrefix,
    ],
    [{ PRODUCT_BUNDLE_IDENTIFIER: "com.example.m.host", DEVELOPMENT_TEAM: "" }, HARNESS.env.team],
  ])("stops the build when a variable is unset: %j", (settings, named) => {
    expect(check).not.toBeNull();
    const r = runCheck(settings);
    expect(r.status).toBe(1);
    expect(r.stdout).toMatch(new RegExp(`^error: ${named} is not set`));
  });

  it("lets the build go on when both are set", () => {
    const r = runCheck({
      PRODUCT_BUNDLE_IDENTIFIER: `com.example.m${HARNESS.bundleSuffix.host}`,
      DEVELOPMENT_TEAM: "ABCDE12345",
    });
    expect([r.status, r.stdout]).toEqual([0, ""]);
  });

  it("lets an unsigned build go on without a team, but not without a prefix", () => {
    const unsigned = { CODE_SIGNING_ALLOWED: "NO", DEVELOPMENT_TEAM: "" };
    const ok = runCheck({ ...unsigned, PRODUCT_BUNDLE_IDENTIFIER: "com.example.m.host" });
    expect([ok.status, ok.stdout]).toEqual([0, ""]);
    const r = runCheck({ ...unsigned, PRODUCT_BUNDLE_IDENTIFIER: ".host" });
    expect(r.status).toBe(1);
    expect(r.stdout).toMatch(new RegExp(`^error: ${HARNESS.env.bundlePrefix} is not set`));
  });

  it("the shipped assets carry no identifiers", () => {
    const all = [HARNESS_DIR, CALIBRATION_PAGE_DIR].flatMap(files).concat(ANALYZE_PY);
    for (const f of all) expect(identifiers(f, readFileSync(f, "utf8")), f).toEqual([]);
  });

  it.each([
    ["App.swift", 'let id = "zz.example-owner.host"'],
    ["project.yml", "bundleIdPrefix: Zz.Owner"],
    ["Info.plist", "<string>uk.co.owner.app</string>"],
    ["ScriptTests.swift", 'let d = "00008110-001234560A12801E"'],
    ["ScriptTests.swift", 'let d = "0123456789abcdef0123456789abcdef01234567"'],
    ["App.swift", 'let sim = "12345678-1234-1234-1234-123456789ABC"'],
    ["project.yml", "DEVELOPMENT_TEAM: ABCDE12345"],
    ["project.yml", "developmentTeam: ABCDE12345"],
    ["Info.plist", "<key>TeamIdentifier</key>\n<string>ABCDE12345</string>"],
    ["analyze.py", "out = '/Users/someone/run'"],
  ])("the identifier scan catches %s: %s", (f, text) => {
    expect(identifiers(f, text)).not.toEqual([]);
  });

  it.each([
    ["ScriptTests.swift", 'static let springboard = "com.apple.springboard"'],
    ["ScriptTests.swift", 'log("state \\(app.state.rawValue)")'],
    ["App.swift", 'Image(systemName: "square.and.arrow.up")'],
    ["project.yml", "bundleIdPrefix: ${MEASURE_BUNDLE_PREFIX}\nDEVELOPMENT_TEAM: ${MEASURE_TEAM}"],
    ["analyze.py", "args.range.split(',')"],
  ])("the identifier scan passes %s: %s", (f, text) => {
    expect(identifiers(f, text)).toEqual([]);
  });

  it("runner path marks carry the command number", () => {
    expect(swift).toContain('attachShot("path-\\(command)-');
    expect(swift).toContain('attachTree("pathtree-\\(command)-');
  });

  it("runner sorts path marks by time, shots first at the same time, as pathMarks names them", () => {
    expect(swift).toContain("marks.sort { $0.0 != $1.0 ? $0.0 < $1.0 : $0.1 < $1.1 }");
    expect(swift).toContain('shots.map { ($0, "s") } + trees.map { ($0, "t") }');
    expect(swift).toContain("let ms = Int((m.0 * 1000).rounded())");
    expect(swift).toContain('attachShot("path-\\(command)-\\(i)-at\\(ms)ms")');
    expect(swift).toContain('attachTree("pathtree-\\(command)-\\(i)-at\\(ms)ms")');
  });
});

/** Reverse-DNS names that may be written out: the home screen, an SF Symbol, the plist DTD host. */
const ALLOWED_DOTTED = new Set(["com.apple.springboard", "square.and.arrow.up", "www.apple.com"]);

/**
 * Identifier-shaped text in one asset: absolute home paths, device ids (the 8-16 hex form, the
 * 40-hex form and UUIDs), a literal signing team, and reverse-DNS names (bundle ids of any
 * prefix) in string literals, or anywhere in a spec or plist.
 */
function identifiers(file: string, text: string): string[] {
  const hits: string[] = [];
  for (const re of [
    /\/Users\/|\/home\//g,
    /\b[0-9A-Fa-f]{8}-[0-9A-Fa-f]{16}\b/g,
    /\b[0-9A-Fa-f]{40}\b/g,
    /\b[0-9A-Fa-f]{8}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{12}\b/g,
    /\b(?:bundleIdPrefix|PRODUCT_BUNDLE_IDENTIFIER|CFBundleIdentifier)(?:<\/key>\s*<string>|["']?\s*[:=]\s*["']?)(?!\$[{(])\w/g,
    /\b(?:DEVELOPMENT_TEAM|developmentTeam|DevelopmentTeam|TeamIdentifier|teamID)(?:<\/key>\s*<string>|["']?\s*[:=]\s*["']?)(?!\$\{)[A-Z0-9]{10}\b/g,
  ]) {
    for (const m of text.matchAll(re)) hits.push(m[0]);
  }
  const whole = /\.(?:ya?ml|plist)$/.test(file);
  const scopes = whole
    ? [text.replace(/<!DOCTYPE[^>]*>/g, "")]
    : [...text.matchAll(/"[^"\n]*"|'[^'\n]*'|`[^`]*`/g)].map((m) => m[0]);
  for (const scope of scopes) {
    const plain = scope.replace(/\\\([^)]*\)/g, ""); // drop Swift interpolations
    for (const m of plain.matchAll(/\b[a-z][a-z0-9-]*(?:\.[a-z0-9-]+){2,}(?![\w(])/gi)) {
      if (!ALLOWED_DOTTED.has(m[0]) && !m[0].startsWith("com.example.")) hits.push(m[0]);
    }
  }
  return hits;
}

describe("the calibration page", () => {
  const page = read(CALIBRATION_PAGE_DIR, "index.html");
  const source = /function vel\(pts,win\)\{[\s\S]*?\n {2}\}\n {2}function peak[^\n]*\n/.exec(
    page,
  )?.[0];
  // The page's own functions, run in a fresh context.
  const fns: unknown = runInNewContext(`${source ?? ""}; ({ vel, peak })`);
  const call = (name: "vel" | "peak", ...args: unknown[]): unknown => {
    const f: unknown = typeof fns === "object" && fns !== null ? Reflect.get(fns, name) : undefined;
    if (typeof f !== "function") throw new Error(`the page has no function ${name}`);
    return Reflect.apply(f, undefined, args);
  };
  const vel = (pts: object[], win: number) => call("vel", pts, win);
  const peak = (pts: object[]) => call("peak", pts);

  it("measures swipe velocity from samples inside the window", () => {
    const pts = [0, 16, 32, 48].map((t) => ({ t, x: t * 2 }));
    expect(vel(pts, 40)).toBe(2000);
    expect(peak(pts)).toBe(2000);
  });

  it("offers Skip on a test step until the test has recorded something", () => {
    const labels = /function recorded\(id\)\{[^\n]*\n(function nextLabel\(\)\{[^\n]*\n)/.exec(
      page,
    )?.[0];
    expect(labels).toBeDefined();
    const button = { textContent: "" };
    const R = {
      tests: { taps: null as null | { taps: object[] }, swipes: [], hold: [], reach: [] },
    };
    const steps = [{ id: "intro" }, { id: "taps" }, { id: "results" }];
    const label = (cur: number): unknown =>
      runInNewContext(`${labels ?? ""}; nextLabel(); button.textContent`, {
        R,
        steps,
        cur,
        button,
        $: () => button,
      });
    expect(label(0)).toBe("Start");
    R.tests.taps = { taps: [] };
    expect(label(1)).toBe("Skip");
    R.tests.taps.taps.push({ n: 1 });
    expect(label(1)).toBe("Next");
    expect(label(2)).toBe("Start over");
  });

  it("reports velocity as unknown, not 0, when the samples are further apart than the window", () => {
    const pts = [
      { t: 0, x: 0 },
      { t: 120, x: 300 },
    ];
    expect(vel(pts, 100)).toBeNull();
    expect(peak(pts)).toBeNull();
  });
});
