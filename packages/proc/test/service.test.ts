import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:net";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import type { Clock } from "@keel-kit/base";
import { afterEach, describe, expect, it } from "vitest";
import {
  boundedExec,
  createStopperRegistry,
  inProcessOwner,
  nodeTeardownDeps,
} from "../src/index.ts";
import {
  BASE_ENV_NAMES,
  freePort,
  portFree,
  type RunningService,
  readLaunchConfig,
  scrapeLocalUrl,
  startService,
} from "../src/service.ts";
import { Supervisor } from "../src/supervisor.ts";
import { writeAutoPortLaunch } from "../src/testing.ts";
import { clock, env, readAll, scratchDir, start, until } from "./support.ts";

const START_SERVICE = fileURLToPath(new URL("./fixtures/start-service.ts", import.meta.url));

const exec = boundedExec({ clock, env });
const owners: { cleanup(): Promise<unknown> }[] = [];
const servers: Server[] = [];

afterEach(async () => {
  for (const o of owners.splice(0)) await o.cleanup();
  for (const s of servers.splice(0)) s.close();
});

// The listener can accept connections before the supervisor has copied stdout to the log. The url then names
// the address that answered, so the port tells whose line it is.
async function checkLaunch(service: RunningService): Promise<void> {
  const response = await fetch(service.url);
  expect(await response.text()).toBe("ok");
  const { port } = new URL(service.url);
  await expect.poll(() => service.tail()).toEqual([`listening on http://localhost:${port}`]);
}

function project(configurations?: unknown[]): string {
  const dir = scratchDir("proc-svc-");
  if (configurations !== undefined) {
    mkdirSync(join(dir, ".claude"));
    writeFileSync(
      join(dir, ".claude", "launch.json"),
      JSON.stringify({ version: "0.0.1", configurations }),
    );
  }
  return dir;
}

function owner(): ReturnType<typeof inProcessOwner<string>> {
  const o = inProcessOwner(
    nodeTeardownDeps<string>({
      stoppers: createStopperRegistry<string>([]),
      saveRecord: () => Promise.resolve(),
      exec,
      clock,
      graceMs: 200,
    }),
  );
  owners.push(o);
  return o;
}

const nodeEntry = (name: string, code: string, extra: Record<string, unknown> = {}): unknown => ({
  name,
  runtimeExecutable: process.execPath,
  runtimeArgs: ["-e", code],
  ...extra,
});

/**
 * The system clock until the file at path exists, then a clock past any deadline: a wait that must end
 * in a timeout ends right after the service did what the test waits for, however slow the machine.
 */
function clockUntil(path: string): Clock {
  return {
    now: () => Date.now() + (existsSync(path) ? 1e9 : 0),
    setTimeout: (fn, ms) => clock.setTimeout(fn, ms),
  };
}

/** A node one-liner fragment that creates the file at path. */
const touch = (path: string): string =>
  `require("node:fs").writeFileSync(${JSON.stringify(path)},"")`;

describe("readLaunchConfig", () => {
  it.each<[string, unknown[] | undefined, string | undefined, string]>([
    ["no launch.json", undefined, undefined, "missing"],
    ["no entry of that name", [{ name: "a", runtimeExecutable: "x" }], "b", "no_match"],
    [
      "several entries and no name",
      [
        { name: "a", runtimeExecutable: "x" },
        { name: "b", runtimeExecutable: "y" },
      ],
      undefined,
      "ambiguous",
    ],
    ["only a shell command", [{ name: "a", command: "npm run dev" }], "a", "shell_command"],
    ["a port-only entry", [{ name: "a", port: 3000 }], "a", "no_command"],
  ])("refuses %s", (_name, configurations, name, reason) => {
    const r = readLaunchConfig(project(configurations), name);
    expect(r.ok ? "ok" : r.error).toMatchObject({ kind: "bad_launch_config", reason });
  });

  it("reads a project directory given relative to the working directory", () => {
    const dir = project([{ name: "a", runtimeExecutable: "x" }]);
    const r = readLaunchConfig(relative(process.cwd(), dir), "a");
    expect(r.ok ? r.value.name : r.error.message).toBe("a");
  });

  it("refuses a file that is not JSON", () => {
    const dir = project([]);
    writeFileSync(join(dir, ".claude", "launch.json"), "{ nope");
    const r = readLaunchConfig(dir);
    expect(r.ok ? "ok" : r.error).toMatchObject({ reason: "malformed" });
  });

  it("resolves workspaceFolder, prefers runtimeExecutable and skips invalid entries", () => {
    const dir = project([
      { name: 42 },
      {
        name: "web",
        runtimeExecutable: "${workspaceFolder}/bin/serve",
        runtimeArgs: ["--root", "${workspaceFolder}"],
        program: "ignored.js",
        cwd: "app",
        env: { DATA: "${workspaceFolder}/data" },
        port: 3000,
        unknownKey: true,
      },
    ]);
    const r = readLaunchConfig(dir, "web");
    expect(r.ok && r.value).toEqual({
      name: "web",
      cmd: `${dir}/bin/serve`,
      args: ["--root", dir],
      cwd: join(dir, "app"),
      env: { DATA: `${dir}/data` },
      port: 3000,
      autoPort: false,
    });
  });

  it("runs a program with this node", () => {
    const r = readLaunchConfig(
      project([{ name: "p", program: "server.js", args: ["-v"], autoPort: true }]),
    );
    expect(r.ok && [r.value.cmd, r.value.args, r.value.autoPort]).toEqual([
      process.execPath,
      ["server.js", "-v"],
      true,
    ]);
  });
});

describe("scrapeLocalUrl", () => {
  it.each<[string, { host: string; port: number } | undefined]>([
    ["  ➜  Local:   http://localhost:5173/", { host: "localhost", port: 5173 }],
    ["\u001b[32mhttp://127.0.0.1:8080\u001b[0m", { host: "127.0.0.1", port: 8080 }],
    ["listening on http://[::1]:4000", { host: "[::1]", port: 4000 }],
    ["see https://example.com:443/docs", undefined],
    ["port 3000", undefined],
  ])("%s", (line, found) => {
    expect(scrapeLocalUrl(line)).toEqual(found);
  });
});

describe("startService", () => {
  it("starts an autoPort service on a free port and the owner stops it", async () => {
    const dir = project();
    const cfg = readLaunchConfig(dir, writeAutoPortLaunch(dir));
    if (!cfg.ok) throw new Error(cfg.error.message);
    const o = owner();
    const svc = await startService(cfg.value, o, { timeoutMs: 5000, env });
    if (!svc.ok) throw new Error(svc.error.message);
    expect(await (await fetch(svc.value.url)).text()).toBe("ok");
    await o.cleanup();
    expect(await until(() => svc.value.exited())).toBe(true);
  });

  it("waits on the port the service printed when it binds another one", async () => {
    const code =
      'const s=require("node:http").createServer((q,r)=>r.end("moved")).listen(0,"127.0.0.1",()=>console.log("ready at http://localhost:"+s.address().port))';
    const cfg = readLaunchConfig(project([nodeEntry("moved", code, { autoPort: true })]));
    if (!cfg.ok) throw new Error(cfg.error.message);
    const svc = await startService(cfg.value, owner(), { timeoutMs: 5000, env });
    if (!svc.ok) throw new Error(svc.error.message);
    expect(await (await fetch(svc.value.url)).text()).toBe("moved");
  });

  it("passes only the base variables of this process by default, never the rest of its environment", async () => {
    const code =
      'const s=require("node:http").createServer((q,r)=>r.end(Object.keys(process.env).sort().join(","))).listen(Number(process.env.PORT),"127.0.0.1")';
    const cfg = readLaunchConfig(
      project([nodeEntry("envdump", code, { autoPort: true, env: { A: "1" } })]),
    );
    if (!cfg.ok) throw new Error(cfg.error.message);
    process.env["PROC_TEST_SECRET_TOKEN"] = "canary-5e1d";
    try {
      const svc = await startService(cfg.value, owner(), { timeoutMs: 5000 });
      if (!svc.ok) throw new Error(svc.error.message);
      const names = (await (await fetch(svc.value.url)).text()).split(",");
      expect(names).toContain("PATH");
      expect(names).toEqual(expect.arrayContaining(["A", "PORT"]));
      expect(names).not.toContain("PROC_TEST_SECRET_TOKEN");
      expect(
        names.every(
          (n) =>
            BASE_ENV_NAMES.includes(n) ||
            n.startsWith("LC_") ||
            n === "A" ||
            n === "PORT" ||
            n.startsWith("__CF"),
        ),
      ).toBe(true);
    } finally {
      delete process.env["PROC_TEST_SECRET_TOKEN"];
    }
  });

  it("names a working directory that does not exist", async () => {
    const dir = project();
    const cfg = readLaunchConfig(dir, writeAutoPortLaunch(dir));
    if (!cfg.ok) throw new Error(cfg.error.message);
    const svc = await startService({ ...cfg.value, cwd: join(dir, "gone") }, owner(), { env });
    expect(svc.ok ? "ok" : svc.error.message).toContain(`working directory ${join(dir, "gone")}`);
  });

  it.each([
    ["is not executable", "EACCES"],
    ["does not exist", "ENOENT"],
  ])("settles in a script with nothing else to do when the program %s", async (what, code) => {
    const dir = scratchDir("proc-svc-");
    const program = join(dir, "program.mjs");
    if (what === "is not executable") writeFileSync(program, "", { mode: 0o644 });
    const child = start(
      process.execPath,
      ["--conditions=keel-source", START_SERVICE, program, dir],
      { stdio: ["ignore", "pipe", "inherit"] },
    );
    const out = await readAll(child.stdout);
    expect([(await child.exited).code, out]).toEqual([
      0,
      `${JSON.stringify(`${program} could not start (${code})`)}\ntrue\n`,
    ]);
  });

  it("refuses a declared port that is taken", async () => {
    const port = await freePort();
    const busy = createServer().listen(port, "127.0.0.1");
    servers.push(busy);
    await new Promise((r) => busy.once("listening", r));
    const cfg = readLaunchConfig(
      project([nodeEntry("fixed", "setTimeout(()=>{},9000)", { port })]),
    );
    if (!cfg.ok) throw new Error(cfg.error.message);
    const svc = await startService(cfg.value, owner(), { env });
    expect(svc.ok ? "ok" : svc.error).toMatchObject({ kind: "port_in_use", port });
  });

  it("refuses a declared port that another server holds on any local address", async () => {
    const hosts = ["0.0.0.0", "::", "::1"];
    const kinds: string[] = [];
    for (const host of hosts) {
      const port = await freePort();
      const stranger = createServer();
      const listening = await new Promise<boolean>((resolve) => {
        stranger.once("error", () => resolve(false));
        stranger.listen(port, host, () => resolve(true));
      });
      // A machine without IPv6 cannot have a stranger there.
      if (!listening) continue;
      servers.push(stranger);
      const cfg = readLaunchConfig(
        project([nodeEntry("fixed", "setTimeout(()=>{},9000)", { port })]),
      );
      if (!cfg.ok) throw new Error(cfg.error.message);
      const svc = await startService(cfg.value, owner(), { env });
      kinds.push(svc.ok ? `ok on ${host}` : svc.error.kind);
    }
    expect(kinds.length).toBeGreaterThan(0);
    expect(kinds.filter((k) => k !== "port_in_use")).toEqual([]);
  });

  it("reports server_exited with the output tail", async () => {
    const cfg = readLaunchConfig(
      project([nodeEntry("bad", 'console.log("boom");process.exitCode=3', { autoPort: true })]),
    );
    if (!cfg.ok) throw new Error(cfg.error.message);
    const svc = await startService(cfg.value, owner(), { timeoutMs: 30_000, env });
    expect(svc.ok ? "ok" : svc.error).toMatchObject({
      kind: "server_exited",
      message: "bad exited before it answered (exit code 3)",
      tail: ["boom"],
    });
  });

  it("names the signal that ended a supervised service in server_exited", async () => {
    const stateDir = scratchDir("proc-svc-sig-");
    const sup = await Supervisor.start({
      session: "sig",
      stateDir,
      deps: { types: [], ownerPid: process.pid, env, tickMs: 50, graceMs: 200 },
    });
    if (!sup.ok) throw new Error(sup.error.message);
    owners.push(sup.value);
    const cfg = readLaunchConfig(
      project([nodeEntry("killed", 'process.kill(process.pid,"SIGKILL")', { autoPort: true })]),
    );
    if (!cfg.ok) throw new Error(cfg.error.message);
    const svc = await startService(cfg.value, sup.value, { timeoutMs: 30_000, env });
    expect(svc.ok ? "ok" : svc.error.message).toBe(
      "killed exited before it answered (signal SIGKILL)",
    );
  });

  it("names the address that answered when the service prints no URL", async () => {
    const code =
      'require("node:http").createServer((q,r)=>r.end("quiet")).listen(Number(process.env.PORT),"127.0.0.1")';
    const cfg = readLaunchConfig(project([nodeEntry("quiet", code, { autoPort: true })]));
    if (!cfg.ok) throw new Error(cfg.error.message);
    const svc = await startService(cfg.value, owner(), { timeoutMs: 5000, env });
    if (!svc.ok) throw new Error(svc.error.message);
    expect(svc.value.url).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/);
  });

  it("reports server_not_up with the output tail", async () => {
    const mark = join(scratchDir("proc-svc-mark-"), "printed");
    const code = `console.log("thinking");${touch(mark)};setTimeout(()=>{},9000)`;
    const cfg = readLaunchConfig(project([nodeEntry("slow", code, { autoPort: true })]));
    if (!cfg.ok) throw new Error(cfg.error.message);
    const svc = await startService(cfg.value, owner(), {
      timeoutMs: 30_000,
      env,
      clock: clockUntil(mark),
    });
    expect(svc.ok ? "ok" : svc.error).toMatchObject({ kind: "server_not_up", tail: ["thinking"] });
  });

  it("puts the assigned port in place of $PORT and waits until readyPath answers below 500", async () => {
    const code = [
      'const port=Number(process.argv.find((a)=>a.startsWith("listen:")).slice(7));let n=0;',
      'require("node:http").createServer((q,r)=>{if(q.url==="/ready"){n++;r.statusCode=n<3?503:200;r.end();}',
      'else r.end(String(n));}).listen(port,"127.0.0.1",()=>console.log("up"));',
    ].join("");
    const cfg = readLaunchConfig(
      project([
        nodeEntry("ready", code, { runtimeArgs: ["-e", code, "listen:$PORT"], autoPort: true }),
      ]),
    );
    if (!cfg.ok) throw new Error(cfg.error.message);
    const svc = await startService(cfg.value, owner(), {
      timeoutMs: 5000,
      env,
      readyPath: "/ready",
    });
    if (!svc.ok) throw new Error(svc.error.message);
    expect(Number(await (await fetch(`${svc.value.url}/hits`)).text())).toBe(3);
  });

  it("reports server_not_up while readyPath never answers below 500", async () => {
    const mark = join(scratchDir("proc-svc-mark-"), "asked");
    const code = [
      "let n=0;",
      'require("node:http").createServer((q,r)=>{if(++n===2)',
      touch(mark),
      ';r.statusCode=503;r.end();}).listen(Number(process.env.PORT),"127.0.0.1",()=>console.log("up"));',
    ].join("");
    const cfg = readLaunchConfig(project([nodeEntry("never", code, { autoPort: true })]));
    if (!cfg.ok) throw new Error(cfg.error.message);
    const svc = await startService(cfg.value, owner(), {
      timeoutMs: 30_000,
      env,
      readyPath: "/ready",
      clock: clockUntil(mark),
    });
    expect(svc.ok ? "ok" : svc.error).toMatchObject({ kind: "server_not_up", tail: ["up"] });
  });

  it("stops a service that retitled itself when the in-process owner tears down", async () => {
    const code = [
      'process.title="retitled-server";',
      'require("node:http").createServer((q,r)=>r.end("ok"))',
      '.listen(Number(process.env.PORT),"127.0.0.1",()=>console.log("up"));',
    ].join("");
    const cfg = readLaunchConfig(project([nodeEntry("titled", code, { autoPort: true })]));
    if (!cfg.ok) throw new Error(cfg.error.message);
    const o = owner();
    const svc = await startService(cfg.value, o, { timeoutMs: 5000, env });
    if (!svc.ok) throw new Error(svc.error.message);
    expect(await o.cleanup()).toEqual({
      items: [{ what: "process titled", outcome: "stopped" }],
      complete: true,
    });
    expect(await until(() => svc.value.exited())).toBe(true);
    const gone = await fetch(svc.value.url).then(
      () => false,
      () => true,
    );
    expect(gone).toBe(true);
  });

  it("starts a service under a supervisor and reads its tail from the log", async () => {
    const stateDir = scratchDir("proc-svc-sup-");
    const sup = await Supervisor.start({
      session: "svc",
      stateDir,
      deps: { types: [], ownerPid: process.pid, env, tickMs: 50, graceMs: 200 },
    });
    if (!sup.ok) throw new Error(sup.error.message);
    owners.push(sup.value);
    const cfg = readLaunchConfig(stateDir, writeAutoPortLaunch(stateDir));
    if (!cfg.ok) throw new Error(cfg.error.message);
    const first = await startService(cfg.value, sup.value, { timeoutMs: 5000, env });
    if (!first.ok) throw new Error(first.error.message);
    await checkLaunch(first.value);
    // A second launch of the same name shares the log; it reports its own URL, never the first one's.
    const second = await startService(cfg.value, sup.value, { timeoutMs: 5000, env });
    if (!second.ok) throw new Error(second.error.message);
    expect(second.value.url).not.toBe(first.value.url);
    await checkLaunch(second.value);
    owners.pop();
    const report = await sup.value.cleanup();
    expect(report.items).toEqual([
      { what: "process web", outcome: "stopped" },
      { what: "process web", outcome: "stopped" },
    ]);
    expect(await until(() => first.value.exited() && second.value.exited())).toBe(true);
  });
});

describe("portFree", () => {
  it.each([0, -1, 70_000, 1.5, Number.NaN])("refuses %s, which is no TCP port", async (port) => {
    await expect(portFree(port)).rejects.toThrow(/from 1 to 65535/);
  });
});

describe("freePort", () => {
  it("hands out a port that can be bound", async () => {
    const port = await freePort();
    const s = createServer().listen(port, "127.0.0.1");
    servers.push(s);
    await new Promise((r) => s.once("listening", r));
    expect(port).toBeGreaterThan(0);
  });
});
