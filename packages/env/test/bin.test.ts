import { spawnSync } from "node:child_process";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { SEE_FULL_ERROR } from "../src/bin/cli.ts";
import { secretManifestSchema } from "../src/index.ts";
import { asyncMessage } from "../src/parse.ts";
import { appEnv } from "./fixtures/app-env.ts";
import { GUARD_CANARY } from "./fixtures/guard-env.ts";

const FIXTURE = join(import.meta.dirname, "fixtures", "app-env.ts");

/** Runs keel-env from source, as Node strips its types. */
function keelEnv(
  args: readonly string[],
  env: Record<string, string> = {},
): { status: number | null; stdout: string; stderr: string } {
  const bin = join(import.meta.dirname, "..", "src", "bin", "keel-env.ts");
  return spawnSync(process.execPath, ["--conditions=keel-source", bin, ...args], {
    cwd: import.meta.dirname,
    env: { PATH: process.env["PATH"] ?? "", ...env },
    encoding: "utf8",
  });
}

describe("keel-env", () => {
  it("prints the contract's .env.example, the module given relative to the working folder", () => {
    const r = keelEnv(["example", "fixtures/app-env.ts", "--export", "appEnv"]);
    expect([r.status, r.stderr]).toEqual([0, ""]);
    expect(r.stdout).toBe(appEnv.example());
  });

  it("prints the SecretManifest as JSON that the schema accepts", () => {
    const r = keelEnv(["manifest", FIXTURE, "--export", "appEnv"]);
    expect(r.status).toBe(0);
    expect(secretManifestSchema.parse(JSON.parse(r.stdout))).toEqual(appEnv.manifest());
  });

  it("checks the process environment: exit 1 with every problem, exit 0 when valid", () => {
    const bad = keelEnv(["check", FIXTURE, "--export", "baseEnv"], { NODE_ENV: "production" });
    expect(bad.status).toBe(1);
    expect(bad.stderr).toBe(
      [
        "environment invalid: 3 problems",
        "  missing: APP_ORIGIN is required in production",
        "  missing: APP_DATABASE_URL (or APP_DATABASE_URL_FILE) is required",
        "  missing: APP_SESSION_KEY (or APP_SESSION_KEY_FILE) is required in production",
        "",
      ].join("\n"),
    );
    const good = keelEnv(["check", FIXTURE, "--export", "baseEnv"], {
      NODE_ENV: "test",
      APP_DATABASE_URL: "pg://db",
    });
    expect([good.status, good.stdout]).toEqual([0, "environment ok: mode test\n"]);
  });

  it("exits 2 with a reason for usage errors and a module without one clear contract", () => {
    const usage = keelEnv(["deploy", FIXTURE]);
    expect(usage.status).toBe(2);
    expect(usage.stderr).toContain("usage: keel-env example|manifest|check");
    const two = keelEnv(["example", FIXTURE]);
    expect([two.status, two.stderr]).toEqual([
      2,
      "keel-env: the module exports 2 contracts; name one with --export\n",
    ]);
    const missing = keelEnv(["example", "fixtures/nothing-here.ts"]);
    expect(missing.status).toBe(2);
    expect(missing.stderr).toBe(
      `keel-env: the module failed to load: Error (ERR_MODULE_NOT_FOUND)\n${SEE_FULL_ERROR}\n`,
    );
  });

  it("checks a schema that returns a promise or throws without showing the value, and refuses an async one", () => {
    const CANARY = "async-canary-7Hq2";
    const env = { P_CREDS: `{"k":"${CANARY}`, P_TOKEN: CANARY, P_TRIMMED: CANARY };
    const r = keelEnv(["check", "fixtures/promise-env.ts"], env);
    expect([r.status, r.stdout]).toEqual([1, ""]);
    expect(r.stderr).toContain("environment invalid: 3 problems\n");
    expect(r.stdout + r.stderr).not.toContain(CANARY);
    const refused = keelEnv(["check", "fixtures/async-env.ts"], env);
    expect([refused.status, refused.stdout]).toEqual([2, ""]);
    expect(refused.stderr).toBe(
      `keel-env: the module failed to load: InvariantError\n${SEE_FULL_ERROR}\n`,
    );
  });

  it("names an import error by its name alone, never its message, which may quote the environment", () => {
    const r = keelEnv(["check", "fixtures/import-throws.ts"], { APP_CREDS: GUARD_CANARY });
    expect([r.status, r.stdout]).toEqual([2, ""]);
    expect(r.stderr).toBe(`keel-env: the module failed to load: SyntaxError\n${SEE_FULL_ERROR}\n`);
  });

  it("names an error the contract's own code throws by its name alone", () => {
    const r = keelEnv(["example", "fixtures/guard-env.ts", "--export", "throwingContract"], {
      H_KEY: GUARD_CANARY,
    });
    expect([r.status, r.stdout]).toEqual([2, ""]);
    expect(r.stderr).toBe(`keel-env: the contract threw Error\n${SEE_FULL_ERROR}\n`);
  });

  it.each([
    [
      "fileEnv",
      { H_KEY_FILE: GUARD_CANARY },
      "file_unreadable: H_KEY_FILE names a file that cannot be read (not found)",
    ],
    ["throwingErrorEnv", { H_KEY: GUARD_CANARY }, "invalid: H_KEY is invalid: too_small"],
    ["rejectingErrorEnv", { H_KEY: GUARD_CANARY }, "invalid: H_KEY is invalid: too_small"],
    ["foreignPromiseEnv", { H_KEY: GUARD_CANARY }, `invalid: ${asyncMessage("H_KEY")}`],
    ["castCodeEnv", { H_KEY: GUARD_CANARY }, "invalid: H_KEY is invalid: custom"],
  ])("checks %s without showing the value", (name, env, line) => {
    const r = keelEnv(["check", "fixtures/guard-env.ts", "--export", name], env);
    expect([r.status, r.stdout]).toEqual([1, ""]);
    expect(r.stderr).toContain(`  ${line}\n`);
    expect(r.stderr).not.toContain(GUARD_CANARY);
  });

  it("prints its usage on --help", () => {
    const r = keelEnv(["--help"]);
    expect([r.status, r.stdout.startsWith("usage: keel-env")]).toEqual([0, true]);
  });
});
