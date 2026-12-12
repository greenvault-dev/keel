import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { inspect } from "node:util";
import { afterEach, describe, expect, it } from "vitest";
import { Secret } from "../src/index.ts";
import { processEnvSource } from "../src/node.ts";

let scratch = "";
afterEach(() => {
  if (scratch !== "") rmSync(scratch, { recursive: true, force: true });
  scratch = "";
});

describe("Secret under Node", () => {
  it("prints as [secret] through util.inspect, also nested and with hidden fields shown", () => {
    const s = new Secret("node-inspect-canary-123");
    expect(inspect(s)).toBe("[secret]");
    expect(inspect({ db: { password: s } }, { showHidden: true, depth: 5 })).not.toContain(
      "canary",
    );
    expect(String(s)).toBe("[secret]");
  });
});

describe("processEnvSource", () => {
  it("names a directory, a missing file and a file it may not read", () => {
    scratch = mkdtempSync(join(tmpdir(), "keel-env-node-"));
    const locked = join(scratch, "locked");
    writeFileSync(locked, "x", { mode: 0o000 });
    const source = processEnvSource();
    const kind = (path: string): string => {
      const r = source.readFile(path);
      return r.ok ? "ok" : r.error.kind;
    };
    expect(kind(scratch)).toBe("is_directory");
    expect(kind(join(scratch, "missing"))).toBe("not_found");
    // Root reads any file; the check only holds for an ordinary user.
    expect(kind(locked)).toBe(process.getuid?.() === 0 ? "ok" : "permission_denied");
  });

  it("takes a copy of the environment when it is made", () => {
    const name = "KEEL_ENV_NODE_TEST_COPY";
    process.env[name] = "before";
    const source = processEnvSource();
    process.env[name] = "after";
    expect(source.env[name]).toBe("before");
    delete process.env[name];
  });
});

/** Runs a boot fixture, which calls loadOrExit over the given environment. */
function boot(
  env: Record<string, string>,
  fixture = "boot.ts",
  args: readonly string[] = [],
): {
  status: number | null;
  stdout: string;
  stderr: string;
} {
  const script = join(import.meta.dirname, "fixtures", fixture);
  return spawnSync(process.execPath, ["--conditions=keel-source", script, ...args], {
    env: { PATH: process.env["PATH"] ?? "", ...env },
    encoding: "utf8",
  });
}

describe("loadOrExit", () => {
  it("returns the loaded values when the environment is valid", () => {
    const r = boot({
      NODE_ENV: "development",
      APP_DATABASE_URL: "pg://db",
      APP_MAIL_MAIL_FROM: "a@example.com",
      APP_MAIL_OUTBOX_FILE: "out",
    });
    expect(r.stderr).toBe("");
    expect([r.status, r.stdout]).toEqual([0, "booted development 3000\n"]);
  });

  it("writes every problem to standard error and exits 1, without any value", () => {
    const r = boot({ NODE_ENV: "production", APP_SESSION_KEY: "short-secret-canary" });
    expect(r.status).toBe(1);
    expect(r.stdout).toBe("");
    expect(r.stderr).toContain("environment invalid: 5 problems\n");
    expect(r.stderr).toContain("  missing: APP_ORIGIN is required in production\n");
    expect(r.stderr).toContain("  none_of_required: mail transport: set one of");
    expect(r.stderr).not.toContain("canary");
  });

  it("reports a secret whose schema throws as invalid, with the other problems and without its value", () => {
    const r = boot({ T_CREDS: "throwing-transform-canary-7Hq2" }, "boot-throwing.ts");
    expect(r.status).toBe(1);
    expect(r.stderr).toContain("environment invalid: 2 problems\n");
    expect(r.stderr).toContain("  invalid: T_CREDS is invalid: its schema threw");
    expect(r.stderr).toContain("  missing: T_PORT is required\n");
    expect(JSON.parse(r.stdout)).toEqual({
      level: "error",
      event: "env.invalid",
      problems: [
        { kind: "invalid", name: "T_CREDS" },
        { kind: "missing", name: "T_PORT" },
      ],
    });
    expect(r.stdout + r.stderr).not.toContain("canary");
  });
});

describe("a schema that returns a promise or throws, in a child process", () => {
  const CANARY = "async-canary-7Hq2";
  const ENV = { P_CREDS: `{"k":"${CANARY}`, P_TOKEN: CANARY, P_TRIMMED: CANARY };

  it("load() reports each variable, and no promise rejects unhandled after it", () => {
    const r = boot(ENV, "boot-promise.ts", ["load"]);
    expect([r.status, r.stdout]).toEqual([0, "done\n"]);
    expect(r.stderr).toContain("environment invalid: 3 problems\n");
    expect(r.stderr).toContain("  invalid: P_CREDS is invalid: its schema returned a promise");
    expect(r.stderr).toContain("  invalid: P_TOKEN is invalid: its schema returned a promise");
    expect(r.stderr).toContain("  invalid: P_TRIMMED is invalid: its schema threw");
    expect(r.stdout + r.stderr).not.toContain(CANARY);
  });

  it("loadOrExit exits 1 with the problems and nothing else", () => {
    const r = boot(ENV, "boot-promise.ts", ["exit"]);
    expect([r.status, r.stdout]).toEqual([1, ""]);
    expect(r.stderr).toContain("environment invalid: 3 problems\n");
    expect(r.stderr).not.toContain(CANARY);
  });
});
