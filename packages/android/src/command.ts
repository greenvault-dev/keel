import { systemClock } from "@keel-kit/base";
import { type Command, deviceAlias, driveRoots, opt, scratchDir } from "@keel-kit/drive/node";
import { boundedExec } from "@keel-kit/proc";
import { commandLease, type LeaseCaller, leaseCaller } from "@keel-kit/proc/lease";
import { ok } from "@keel-kit/result";
import { type Answer, fail } from "./adb.ts";
import { AndroidDriver, SETTINGS_NAMESPACES } from "./driver.ts";

type Env = Record<string, string>;

export async function startAndroid(
  c: Command,
  env: Env,
  scratch: string,
  caller: LeaseCaller,
): Promise<Answer<AndroidDriver>> {
  const ctx = await commandLease(c, env, caller);
  if (!ctx.ok) return ctx;
  const { alias, config, lease, stateDir } = ctx.value;
  const app = opt(c, "app");
  const clock = systemClock();
  return AndroidDriver.start({
    lease,
    stateDir,
    scratch,
    device: { alias },
    aliases: config.aliases,
    clock,
    exec: boundedExec({ clock, env }),
    ...(c.args[0] === "start"
      ? { session: opt(c, "as") ?? "android", ...(app === undefined ? {} : { app }) }
      : {}),
  });
}

export async function driveCommand(c: Command, env: Env): Promise<Answer<unknown>> {
  const [op, a, b, d] = c.args;
  const { paths } = driveRoots(env);
  const flags = Object.keys(c.flags);
  const doctor = c.verb === "doctor" && op === "android";
  if (
    flags.some((k) => k !== "device" && !(k === "reinstall" && op === "install")) ||
    (c.extra.length && op !== "shell") ||
    (!doctor && c.verb !== "android")
  )
    return fail(
      "USAGE",
      "Invalid Android options.",
      "Use --device ALIAS. Only install accepts --reinstall.",
    );
  let run: (driver: AndroidDriver) => Promise<Answer<unknown>>;
  if (doctor && c.args.length === 1)
    run = async () => ok({ available: true, alias: deviceAlias(c, env) });
  else if (op === "install" && a && c.args.length === 2)
    run = (driver) => driver.install(a, { reinstall: !!c.flags["reinstall"] });
  else if (op === "shell" && c.args.length === 1 && c.extra.length)
    run = (driver) => driver.shell(c.extra);
  else if (op === "grant" && a && b) run = (driver) => driver.grant(a, c.args.slice(2));
  else if (op === "settings-append" && a && b && d && c.args.length === 4) {
    const ns = SETTINGS_NAMESPACES.find((x) => x === a);
    if (!ns)
      return fail("USAGE", "Unknown settings namespace.", "Choose secure, global or system.");
    run = (driver) => driver.settingsAppend(ns, b, d);
  } else if (op === "launch" && a && c.args.length === 2) run = (driver) => driver.open({ app: a });
  else
    return fail(
      "USAGE",
      "Invalid Android command.",
      "Use android --help for the available commands.",
    );
  const scratch = scratchDir({ session: "android", paths, env });
  if (!scratch.ok) return scratch;
  const r = await startAndroid(c, env, scratch.value, await leaseCaller(env));
  if (!r.ok) return r;
  try {
    return await run(r.value);
  } finally {
    await r.value.close();
  }
}
