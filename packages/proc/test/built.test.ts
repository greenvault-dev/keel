// The built package: the supervisor and the group leader are spawned by path, as JavaScript beside the
// built modules, so only a run from the build shows that those paths and the compiled programs work.
// proc is compiled to a scratch folder; its dependencies are read as source.
import { symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { boundedExec } from "../src/index.ts";
import { clock, env, scratchDir } from "./support.ts";

const PACKAGE = fileURLToPath(new URL("..", import.meta.url));

const SCRIPT = `
const [dist, stateDir] = process.argv.slice(2);
const { Supervisor } = await import(dist + "/supervisor.js");
const { startService } = await import(dist + "/service.js");
const sources = { NODE_OPTIONS: "--conditions=keel-source", PATH: process.env.PATH };
const r = await Supervisor.start({ session: "built", stateDir, deps: { types: [], ownerPid: process.pid, env: sources } });
if (!r.ok) throw new Error(r.error.message);
const sup = r.value;
const out = {};
const launched = await sup.launch({ name: "nap", cmd: "sleep", args: ["30"], env: { PATH: process.env.PATH } });
out.launched = launched.ok;
const code = 'require("node:http").createServer((q, s) => s.end("up")).listen(Number(process.env.PORT), "127.0.0.1")';
const svc = await startService({ name: "web", cmd: process.execPath, args: ["-e", code], cwd: stateDir, env: {}, autoPort: true }, sup, { env: { PATH: process.env.PATH }, timeoutMs: 10000 });
out.service = svc.ok ? await (await fetch(svc.value.url)).text() : svc.error.message;
out.unknown = await sup.request({ op: "nope" }).then(() => "resolved", (e) => e.kind);
out.cleanup = await sup.cleanup();
console.log(JSON.stringify(out));
`;

describe("the built package", () => {
  it("starts a supervisor from the build, launches, serves and cleans up", async () => {
    const dir = scratchDir("proc-built-");
    const exec = boundedExec({ clock, env });
    const built = await exec(
      join(PACKAGE, "node_modules", ".bin", "tsc"),
      [
        "-p",
        join(PACKAGE, "tsconfig.build.json"),
        "--outDir",
        join(dir, "dist"),
        "--declaration",
        "false",
        "--declarationMap",
        "false",
        "--isolatedDeclarations",
        "false",
      ],
      { timeoutMs: 60_000 },
    );
    expect(built.stdout + built.stderr).toBe("");
    // Bare imports in the build resolve through the package's own dependencies.
    symlinkSync(join(PACKAGE, "node_modules"), join(dir, "node_modules"));
    writeFileSync(join(dir, "run.mjs"), SCRIPT);
    const run = await exec(
      process.execPath,
      ["--conditions=keel-source", join(dir, "run.mjs"), join(dir, "dist"), join(dir, "state")],
      { timeoutMs: 30_000 },
    );
    expect(run.stderr).toBe("");
    expect(JSON.parse(run.stdout)).toEqual({
      launched: true,
      service: "up",
      unknown: "invalid",
      cleanup: {
        complete: true,
        items: [
          { what: "process nap", outcome: "stopped" },
          { what: "process web", outcome: "stopped" },
        ],
      },
    });
  });
});
