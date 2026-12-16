import { randomUUID } from "node:crypto";
import { copyFileSync, cpSync, mkdirSync, readdirSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { systemClock } from "@keel-kit/base";
import { type Artifact, artifactPath, DEFAULT_TIMEOUT_MS } from "@keel-kit/drive";
import { assertInScratch } from "@keel-kit/drive/node";
import { HARNESS, HARNESS_DIR, parseScript } from "@keel-kit/measure-harness";
import { type Exec, type ExecOutput, type LineVerdict, runBounded } from "@keel-kit/proc";
import { err, ok } from "@keel-kit/result";
import {
  type Access,
  type Answer,
  authorize,
  classifyRunnerLine,
  fail,
  ownerFailure,
} from "./core.ts";

export interface GuiOptions {
  timeoutMs: number;
  onLine(line: string): LineVerdict;
  env?: Record<string, string>;
}
export interface GuiLauncher {
  run(cmd: string, args: string[], o: GuiOptions): Promise<Answer<ExecOutput>>;
}
export function guiLauncher(exec: Exec, env: Record<string, string>): GuiLauncher {
  return {
    async run(cmd, args, o) {
      const domain = await exec("launchctl", ["managername"], { timeoutMs: 3000 });
      if (domain.code || domain.stdout.trim() !== "Aqua")
        return err(ownerFailure("signing-needs-desktop"));
      const r = await runBounded(cmd, args, {
        ...o,
        guardOwner: true,
        clock: systemClock(),
        env: { ...env, ...o.env },
      });
      return r.ok ? ok(r.value) : fail("TOOL_MISSING", "Cannot launch desktop tool");
    },
  };
}
export interface BuildRunnerConfig {
  project: string;
  derivedData: string;
  team?: string;
  timeoutMs?: number;
}
export interface BuildReport {
  project: string;
  derivedData: string;
  scheme: string;
}
export interface HarnessSetup {
  dir: string;
  team: string;
  bundlePrefix: string;
  timeoutMs?: number;
}
export const scheme = "WebDriverAgentRunner";
export function projectArgs(cfg: BuildReport): string[] {
  return ["-project", cfg.project, "-scheme", cfg.scheme, "-derivedDataPath", cfg.derivedData];
}
export function allowances(seconds: number): string[] {
  return [
    "-parallel-testing-enabled",
    "NO",
    "-test-timeouts-enabled",
    "YES",
    "-default-test-execution-time-allowance",
    String(seconds),
    "-maximum-test-execution-time-allowance",
    String(seconds),
  ];
}
async function desktop(
  gui: GuiLauncher,
  cmd: string,
  args: string[],
  env: Record<string, string>,
  timeoutMs = 300000,
) {
  let problem;
  const r = await gui.run(cmd, args, {
    env,
    timeoutMs,
    onLine(line) {
      if (line.includes(HARNESS.logPrefix)) return "continue";
      const s = classifyRunnerLine(line);
      if (s && "needsOwner" in s) {
        problem = ownerFailure(s.needsOwner);
        return "abort";
      }
      return "continue";
    },
  });
  if (problem) return err(problem);
  if (!r.ok) return r;
  if ("timedOut" in r.value && r.value.timedOut) return err(ownerFailure("unknown-device-prompt"));
  return r.value.code
    ? fail(
        "LAUNCH_FAILED",
        cmd + " failed",
        "Check project paths and desktop signing configuration.",
      )
    : r;
}
async function build(
  cfg: BuildReport,
  gui: GuiLauncher,
  env: Record<string, string>,
  timeoutMs?: number,
  team?: string,
) {
  const r = await desktop(
    gui,
    "xcodebuild",
    [
      "build-for-testing",
      ...projectArgs(cfg),
      "-destination",
      "generic/platform=iOS",
      ...(team ? ["DEVELOPMENT_TEAM=" + team] : []),
    ],
    env,
    timeoutMs,
  );
  return r.ok ? ok(cfg) : r;
}
export async function buildRunner(
  cfg: BuildRunnerConfig,
  exec: Exec,
  gui: GuiLauncher,
): Promise<Answer<BuildReport>> {
  if ((await exec("xcrun", ["--find", "xcodebuild"])).code)
    return fail("TOOL_MISSING", "Select Xcode first");
  return build(
    { project: cfg.project, derivedData: cfg.derivedData, scheme },
    gui,
    {},
    cfg.timeoutMs,
    cfg.team,
  );
}
function harness(o: HarnessSetup) {
  return {
    cfg: {
      project: join(o.dir, "src", HARNESS.project),
      derivedData: join(o.dir, "build"),
      scheme: HARNESS.scheme,
    },
    env: { [HARNESS.env.bundlePrefix]: o.bundlePrefix, [HARNESS.env.team]: o.team },
  };
}
export async function harnessSetup(
  o: HarnessSetup,
  gui: GuiLauncher,
): Promise<Answer<BuildReport>> {
  const { cfg, env } = harness(o),
    src = join(o.dir, "src");
  try {
    mkdirSync(o.dir, { recursive: true, mode: 0o700 });
    cpSync(HARNESS_DIR, src, { recursive: true });
  } catch {
    return fail("LAUNCH_FAILED", "Cannot stage harness");
  }
  const r = await desktop(
    gui,
    "xcodegen",
    ["generate", "--spec", join(src, HARNESS.spec)],
    env,
    o.timeoutMs,
  );
  return r.ok ? build(cfg, gui, env, o.timeoutMs) : r;
}

function scriptLog(text: string) {
  return text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((l) => l.startsWith(HARNESS.logPrefix + " "));
}
function actionLog(v: unknown): string[] {
  if (!v || typeof v !== "object") return [];
  for (const [key, value] of Object.entries(v)) {
    const lines =
      key === "emittedOutput" && typeof value === "string" ? scriptLog(value) : actionLog(value);
    if (lines.some((l) => l.endsWith("script done"))) return lines;
  }
  return [];
}
// Keep __TESTROOT__ relative paths working and leave the build untouched.
async function runTests(
  gui: GuiLauncher,
  cfg: BuildReport,
  env: Record<string, string>,
  udid: string,
  bundle: string,
  timeout: number,
) {
  const products = join(cfg.derivedData, "Build", "Products");
  const files = readdirSync(products).filter(
    (f) => f.startsWith(HARNESS.scheme + "_iphoneos") && f.endsWith(".xctestrun"),
  );
  const [source] = files;
  if (files.length !== 1 || !source)
    return fail(
      "LAUNCH_FAILED",
      "Expected one physical harness build",
      "Run harness setup in a clean cache.",
    );
  const file = join(products, "record-" + randomUUID() + ".xctestrun");
  copyFileSync(join(products, source), file);
  try {
    for (const [key, value] of Object.entries({
      PreferredScreenCaptureFormat: "screenRecording",
      SystemAttachmentLifetime: "keepAlways",
      UserAttachmentLifetime: "keepAlways",
    })) {
      const result = await desktop(
        gui,
        "plutil",
        ["-replace", HARNESS.testTarget + "." + key, "-string", value, file],
        {},
        5000,
      );
      if (!result.ok) return result;
    }
    return await desktop(
      gui,
      "xcodebuild",
      [
        "test-without-building",
        "-xctestrun",
        file,
        "-destination",
        "id=" + udid,
        ...allowances(Math.ceil(timeout / 1000)),
        "-resultBundlePath",
        bundle,
      ],
      env,
      timeout,
    );
  } finally {
    unlinkSync(file);
  }
}
export async function harnessRun(
  o: HarnessSetup & Access & { name: string; script: string; scratch: string },
  gui: GuiLauncher,
): Promise<Answer<Artifact[]>> {
  const live = await authorize(o);
  if (!live.ok) return live;
  const parsed = parseScript(o.script);
  if (parsed.errors.length) return fail("USAGE", "Invalid harness script", parsed.errors[0]);
  const folder = artifactPath(o.scratch, o.name, "run");
  if (!folder.ok) return folder;
  const safe = assertInScratch(folder.value, o.scratch);
  if (!safe.ok) return safe;
  const { cfg, env } = harness(o),
    dir = folder.value,
    bundle = join(dir, "result.xcresult"),
    out = join(dir, "attachments"),
    log = join(dir, "run.log");
  const timeout = Math.min(o.timeoutMs ?? 300000, live.value.until - Date.now());
  if (timeout < 1000) return fail("USAGE", "Renew the lease before running");
  try {
    mkdirSync(dir, { mode: 0o700 });
    const r = await runTests(
      gui,
      cfg,
      { ...env, [HARNESS.scriptEnv]: parsed.script },
      live.value.device,
      bundle,
      timeout,
    );
    if (!r.ok) return r;
    let lines = scriptLog(r.value.stdout + "\n" + r.value.stderr);
    if (!lines.some((l) => l.endsWith("script done"))) {
      const result = await gui.run(
        "xcrun",
        ["xcresulttool", "get", "log", "--type", "action", "--path", bundle],
        { timeoutMs: DEFAULT_TIMEOUT_MS.server, onLine: () => "continue" },
      );
      if (result.ok && !result.value.code) lines = actionLog(JSON.parse(result.value.stdout));
    }
    if (!lines.some((l) => l.endsWith("script done")))
      return fail("LAUNCH_FAILED", "No harness completion marker");
    writeFileSync(log, lines.join("\n"), { flag: "wx", mode: 0o600 });
    const exportResult = await desktop(
      gui,
      "xcrun",
      ["xcresulttool", "export", "attachments", "--path", bundle, "--output-path", out],
      {},
      DEFAULT_TIMEOUT_MS.server,
    );
    if (!exportResult.ok) return exportResult;
    const artifacts: Artifact[] = [
      { kind: "file", path: log, mime: "text/plain" },
      { kind: "file", path: bundle, mime: "application/octet-stream" },
    ];
    for (const file of readdirSync(out, { withFileTypes: true })) {
      if (!file.isFile()) continue;
      const path = join(out, file.name);
      if (!assertInScratch(path, o.scratch).ok) return fail("USAGE", "Unsafe attachment");
      const movie = /\.(mp4|mov)$/i.test(file.name);
      artifacts.push({
        kind: movie ? "recording" : file.name.endsWith(".png") ? "screenshot" : "file",
        path,
        mime: movie
          ? file.name.endsWith(".mov")
            ? "video/quicktime"
            : "video/mp4"
          : file.name.endsWith(".png")
            ? "image/png"
            : "application/octet-stream",
      });
    }
    return ok(artifacts);
  } catch {
    return fail(
      "LAUNCH_FAILED",
      "Cannot collect harness results",
      "Choose a fresh run name and writable scratch.",
    );
  }
}
