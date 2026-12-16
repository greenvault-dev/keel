import { existsSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import {
  attach,
  type LaunchOptions,
  launch,
  launchProfile,
  lockProfile,
  PRESETS,
  probeInstall,
  type Switch,
} from "@keel-kit/browser";
import { WebDriver } from "@keel-kit/browser/driver";
import type { DriveFailure, Driver } from "@keel-kit/drive";
import { readMachineConfig } from "@keel-kit/drive/node";
import { boundedExec } from "@keel-kit/proc";
import { ok, type Result } from "@keel-kit/result";
import {
  type Answer,
  type Command,
  clock,
  type Env,
  failure,
  many,
  opt,
  roots,
  usage,
} from "./common.ts";
import { local } from "./oneshot.ts";
export async function doctor(env: Env, fix: boolean): Promise<Answer> {
  const check = () => probeInstall({ platform: process.platform, env, exists: existsSync });
  let report = await check();
  if (fix && !report.available.includes("chromium")) {
    const req = createRequire(import.meta.url);
    const path = createRequire(req.resolve("@keel-kit/browser")).resolve(
      "playwright-core/package.json",
    );
    const r = await boundedExec({ clock, env })(
      process.execPath,
      [join(dirname(path), "cli.js"), "install", "chromium"],
      { timeoutMs: 180000 },
    );
    if (r.code !== 0)
      return failure(
        "BROWSER_MISSING",
        "Chromium installation failed",
        "Check the Playwright cache and permissions.",
      );
    report = await check();
  }
  return report.available.length
    ? ok({ available: report.available })
    : failure("BROWSER_MISSING", "No browser found", "Use drive doctor web --fix.");
}
export interface Opened {
  driver: Driver;
  cdpEndpoint?: string;
}
export async function web(
  c: Command,
  env: Env,
  scratch: string,
  url?: string,
  preset?: string,
): Promise<Result<Opened, DriveFailure>> {
  const profile = opt(c, "profile"),
    endpoint = opt(c, "attach"),
    extensions = many(c, "extension");
  const switches: Switch[] = [];
  for (const v of many(c, "switch")) {
    if (v !== "autoplay" && v !== "mute" && v !== "offline-except-loopback")
      return usage("Invalid switch");
    switches.push(v);
  }
  const config = readMachineConfig(roots(env).paths);
  if (!config.ok) return config;
  const prefer: Array<NonNullable<LaunchOptions["channel"]>> = [];
  for (const ch of config.value.channels ?? []) {
    if (ch !== "chromium" && ch !== "chrome" && ch !== "msedge") return usage("Unknown channel");
    prefer.push(ch);
  }
  const selected = Object.keys(PRESETS).find((key): key is keyof typeof PRESETS => key === preset);
  if (preset && !selected) return usage("Unknown preset");
  if (endpoint && (profile || extensions.length || switches.length || selected))
    return usage("Cannot change an attached browser");
  const opts: LaunchOptions = {
    env,
    switches,
    extensions,
    headed: !!c.flags["headed"],
    ...(prefer.length ? { prefer } : {}),
    ...(selected ? { preset: selected } : {}),
    ...(c.flags["dark"] ? { colorScheme: "dark" } : {}),
    ...(["web", "run"].includes(c.verb) ? { cdpPort: "auto" } : {}),
  };
  const lock = profile ? lockProfile(profile) : undefined;
  if (lock && !lock.ok) return lock;
  const started = endpoint
    ? await attach(endpoint, { timeoutMs: 10000 })
    : profile && lock
      ? await launchProfile(profile, { ...opts, lock: lock.value })
      : await launch(opts);
  if (!started.ok) return started;
  const driver = WebDriver.from(started.value, scratch);
  if (c.verb === "check" && !c.flags["allow-remote"]) {
    await started.value.context.route("**/*", (route) =>
      local(route.request().url()) ? route.continue() : route.abort(),
    );
  }
  if (url) {
    const result = await driver.open({ url });
    if (!result.ok) {
      await driver.close();
      return result;
    }
  }
  const cdpEndpoint = endpoint ?? started.value.cdpEndpoint;
  return ok({ driver, ...(cdpEndpoint ? { cdpEndpoint } : {}) });
}
