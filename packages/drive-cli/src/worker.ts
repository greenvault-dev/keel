import { createKeyedLane, type Json } from "@keel-kit/base";
import { deviceAlias } from "@keel-kit/drive/node";
import { createStopperRegistry, type StopperRegistry } from "@keel-kit/proc";
import type { LeaseCaller } from "@keel-kit/proc/lease";
import { ok } from "@keel-kit/result";
import { type Env, failure, json, many, parse, reply, sessionResources, usage } from "./common.ts";
import { consent } from "./device.ts";
import { execute } from "./verbs.ts";
import { type Opened, web } from "./web.ts";

let opened: Opened | undefined;
let sim: import("@keel-kit/ios-sim").SimDriver | undefined;
let leased:
  | (LeaseCaller & {
      alias: string;
      driver:
        | import("@keel-kit/ios-device").IosDeviceDriver
        | import("@keel-kit/android").AndroidDriver;
    })
  | undefined;
let info: Json = null;
const lane = createKeyedLane();
export function stoppers(): StopperRegistry<string> {
  const registry = createStopperRegistry<string>(sessionResources);
  registry.register("android-device", {
    async stop(id) {
      if (leased?.driver.kind === "android") {
        const { androidStopper } = await import("@keel-kit/android");
        await androidStopper.stop(id);
        if (await androidStopper.isGone(id)) {
          leased = undefined;
          opened = undefined;
        }
      }
    },
    async isGone() {
      return leased?.driver.kind !== "android";
    },
  });
  registry.register("runner", {
    async stop() {
      if (leased?.driver.kind !== "ios-device") return;
      if (!(await leased.driver.close()).complete) throw new Error("Runner teardown failed");
      leased = undefined;
    },
    async isGone() {
      return leased?.driver.kind !== "ios-device";
    },
  });
  for (const kind of ["browser", "sim"])
    registry.register(kind, {
      async stop() {
        if (opened && !(await opened.driver.close()).complete)
          throw new Error(kind + " teardown failed");
        opened = undefined;
        sim = undefined;
      },
      async isGone() {
        return opened === undefined;
      },
    });
  return registry;
}
async function authorize(data?: Json) {
  return !!(
    leased &&
    data &&
    typeof data === "object" &&
    !Array.isArray(data) &&
    data["holder"] === leased.holder &&
    data["ownerPid"] === leased.ownerPid &&
    (!data["alias"] || data["alias"] === leased.alias) &&
    (await leased.driver.authorized())
  );
}
async function call(data?: Json): Promise<Json> {
  if (!data || typeof data !== "object" || Array.isArray(data)) throw new Error("Invalid request");
  const argv = data["argv"];
  if (!Array.isArray(argv) || !argv.every((x) => typeof x === "string"))
    throw new Error("Invalid arguments");
  const c = parse(argv),
    name = data["name"];
  if (typeof name !== "string") throw new Error("Missing session");
  if (
    (c.verb === "web" || c.verb === "android" || c.verb === "phone" || c.verb === "sim") &&
    !opened
  ) {
    const scratch = data["scratch"],
      serverUrl = data["serverUrl"];
    if (typeof scratch !== "string") throw new Error("Missing scratch");
    const env: Env = {};
    for (const [k, v] of Object.entries(process.env)) if (v !== undefined) env[k] = v;
    if (c.verb === "sim") {
      const target = await import("@keel-kit/ios-sim").catch(() => undefined);
      if (!target)
        return json(reply(c.verb, failure("TOOL_MISSING", "Install @keel-kit/ios-sim"), name));
      const r = await target.startSim(c, env, scratch);
      if (!r.ok) return json(reply(c.verb, r, name));
      sim = r.value;
      opened = { driver: r.value };
      info = json({ scratch, kind: r.value.kind });
      return json(reply(c.verb, ok({ scratch, state: await r.value.state() }), name));
    }
    if (c.verb === "phone" || c.verb === "android") {
      const holder = data["holder"],
        ownerPid = Number(data["ownerPid"]),
        alias = deviceAlias(c, env);
      if (typeof holder !== "string" || !alias) throw new Error("Missing caller");
      const android = c.verb === "android";
      const start = android
        ? await import("@keel-kit/android").then((m) => m.startAndroid).catch(() => undefined)
        : await import("@keel-kit/ios-device").then((m) => m.startPhone).catch(() => undefined);
      if (!start)
        return json(
          reply(
            c.verb,
            failure(
              "TOOL_MISSING",
              android ? "Install @keel-kit/android" : "Install @keel-kit/ios-device",
            ),
            name,
          ),
        );
      const r = await start(c, env, scratch, { holder, ownerPid });
      if (!r.ok) return json(reply(c.verb, r, name));
      leased = { holder, ownerPid, alias, driver: r.value };
      opened = leased;
      info = json({ scratch, kind: r.value.kind });
      return json(
        reply(
          c.verb,
          ok({
            scratch,
            alias,
            ...("adopted" in r.value ? { adopted: r.value.adopted } : {}),
            state: await r.value.state(),
          }),
          name,
        ),
      );
    }
    const r = await web(
      c,
      env,
      scratch,
      c.args[1] ?? (typeof serverUrl === "string" ? serverUrl : undefined),
      many(c, "preset")[0],
    );
    if (!r.ok) return json(reply(c.verb, r, name));
    opened = r.value;
    info = json({ scratch, serverUrl, cdpEndpoint: r.value.cdpEndpoint });
    return json(
      reply(c.verb, ok({ scratch, serverUrl, state: await opened.driver.state() }), name),
    );
  }
  if (sim && (c.verb === "keyboard" || c.verb === "predict")) {
    const arg = c.args[0];
    const result =
      c.verb === "predict" && arg
        ? await sim.predict(/^\d+$/.test(arg) ? Number(arg) : arg)
        : c.verb === "keyboard" && arg === "map"
          ? await sim.keyboardMap()
          : c.verb === "keyboard" && arg === "reset"
            ? await sim.resetKeyboard()
            : usage("keyboard map|reset or predict INDEX|TEXT");
    return json(reply(c.verb, result, name));
  }
  if (leased && !(await authorize(data))) return json(reply(c.verb, consent(), name));
  return json(
    reply(c.verb, opened ? await execute(c, opened.driver) : usage("Session starting"), name),
  );
}
export const handlers: Record<string, (data?: Json) => Promise<Json>> = {
  info: async () => info,
  authorize,
  drive: (data) => lane.run("command", () => call(data)),
};
