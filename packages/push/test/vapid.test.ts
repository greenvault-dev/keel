import { mkdtempSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ReadFailures, Secret } from "@keel-kit/env";
import type { FileFailure } from "@keel-kit/file-store";
import { memoryLogger } from "@keel-kit/log/testing/logger";
import { err } from "@keel-kit/result";
import { afterEach, describe, expect, it } from "vitest";
import { pushEnv, vapidSettings } from "../src/index.ts";
import { type KeyFileSeam, nodeKeyFile, resolveVapid, vapidComponent } from "../src/server.ts";
import { memoryKeyFile } from "../src/testing/key-file.ts";
import { KEY_PAIR, OTHER_PAIR, PRIVATE_KEY, PUBLIC_KEY, SUBJECT } from "./helpers.ts";

const generate = () => OTHER_PAIR;
const mismatched = () => ({ ...KEY_PAIR, privateKey: OTHER_PAIR.privateKey });
const configured = { publicKey: PUBLIC_KEY, privateKey: new Secret(PRIVATE_KEY) };
const file = (pair: object) => ({ "/k.json": JSON.stringify(pair) });

describe("resolveVapid", () => {
  it("prefers the configured keys", () => {
    const fs = memoryKeyFile({ files: file(OTHER_PAIR) });
    const r = resolveVapid({ configured, subject: SUBJECT, keyFile: "/k.json", fs, generate });
    expect(r.source).toBe("config");
    expect(r.vapid?.publicKey).toBe(PUBLIC_KEY);
    expect(r.vapid?.privateKey.reveal()).toBe(PRIVATE_KEY);
  });

  it("reads the key file next", () => {
    const fs = memoryKeyFile({ files: file(KEY_PAIR) });
    const r = resolveVapid({ subject: SUBJECT, keyFile: "/k.json", fs, generate });
    expect(r.source).toBe("store");
    expect(r.vapid?.publicKey).toBe(PUBLIC_KEY);
  });

  it("generates and persists when the file is missing", () => {
    const fs = memoryKeyFile();
    const r = resolveVapid({ subject: SUBJECT, keyFile: "/k.json", fs, generate });
    expect(r.source).toBe("generated");
    expect(JSON.parse(fs.files["/k.json"] ?? "")).toEqual(OTHER_PAIR);
    expect(resolveVapid({ subject: SUBJECT, keyFile: "/k.json", fs, generate }).source).toBe(
      "store",
    );
  });

  it.each([
    ["not JSON", "{not json"],
    ["a mismatched pair", JSON.stringify({ ...KEY_PAIR, privateKey: OTHER_PAIR.privateKey })],
  ])("replaces a key file holding %s and says so", (_, text) => {
    const logger = memoryLogger();
    const fs = memoryKeyFile({ files: { "/k.json": text } });
    const r = resolveVapid({ subject: SUBJECT, keyFile: "/k.json", fs, generate, logger });
    expect(r.source).toBe("generated");
    expect(JSON.parse(fs.files["/k.json"] ?? "")).toEqual(OTHER_PAIR);
    expect(logger.lines.map((l) => l.event)).toContain("push.vapid_key_corrupt");
  });

  it("uses the pair of a process that created the file first", () => {
    const fs = memoryKeyFile();
    let reads = 0;
    const raced: KeyFileSeam<FileFailure> = {
      ...fs,
      // The first read finds nothing; the other process then creates the file.
      read(p) {
        reads += 1;
        if (reads === 1) return err(ReadFailures.make("not_found", "not found"));
        return fs.read(p);
      },
      create(p, text) {
        fs.files[p] = JSON.stringify(KEY_PAIR);
        return fs.create(p, text);
      },
    };
    const r = resolveVapid({ subject: SUBJECT, keyFile: "/k.json", fs: raced, generate });
    expect(r.source).toBe("store");
    expect(r.vapid?.publicKey).toBe(KEY_PAIR.publicKey);
    expect(JSON.parse(fs.files["/k.json"] ?? "")).toEqual(KEY_PAIR);
  });

  it("stays ephemeral when the pair cannot be persisted, and warns", () => {
    const logger = memoryLogger();
    const r = resolveVapid({
      subject: SUBJECT,
      keyFile: "/k.json",
      fs: memoryKeyFile({ writable: false }),
      generate,
      logger,
    });
    expect(r.source).toBe("ephemeral");
    expect(r.vapid?.publicKey).toBe(OTHER_PAIR.publicKey);
    expect(logger.lines.find((l) => l.event === "push.vapid_key_unwritable")?.level).toBe("warn");
    expect(logger.lines.find((l) => l.event === "push.vapid")).toMatchObject({
      level: "warn",
      source: "ephemeral",
    });
    expect(JSON.stringify(logger.lines)).not.toContain(OTHER_PAIR.privateKey);
  });

  it.each([
    ["config", "ok"],
    ["store", "ok"],
    ["generated", "ok"],
    ["ephemeral", "failed"],
    ["disabled", "not_configured"],
  ] as const)(
    "reports the source %s as a component that is %s and never gates readiness",
    (source, status) => {
      const c = vapidComponent(source);
      expect([c.name, c.gatesReadiness, c.status(), c.detail?.()]).toEqual([
        "push",
        false,
        status,
        { source },
      ]);
      expect(vapidComponent(source, "web-push").name).toBe("web-push");
    },
  );

  it("never overwrites a key file it cannot read, and warns", () => {
    const logger = memoryLogger();
    const base = memoryKeyFile({ unreadable: "permission_denied" });
    const fs: KeyFileSeam<FileFailure> = {
      ...base,
      create: () => {
        throw new Error("must not create");
      },
      write: () => {
        throw new Error("must not write");
      },
    };
    const r = resolveVapid({ subject: SUBJECT, keyFile: "/k.json", fs, generate, logger });
    expect(r.source).toBe("ephemeral");
    expect(logger.lines.find((l) => l.event === "push.vapid_key_unreadable")?.level).toBe("warn");
    expect(JSON.stringify(logger.lines)).not.toContain(OTHER_PAIR.privateKey);
  });

  it("is disabled with neither keys nor a key file, with a warning", () => {
    const logger = memoryLogger();
    expect(resolveVapid({ subject: SUBJECT, generate, logger })).toEqual({ source: "disabled" });
    expect(logger.lines.map((l) => [l.event, l.level])).toEqual([["push.vapid", "warn"]]);
  });

  it.each([
    ["a bad subject", { subject: "push@example.com" }],
    ["an http subject", { subject: "http://example.com" }],
    ["a short public key", { configured: { ...configured, publicKey: PUBLIC_KEY.slice(1) } }],
    ["a short private key", { configured: { ...configured, privateKey: new Secret("AQID") } }],
    [
      "a public key of another private key",
      { configured: { ...configured, publicKey: OTHER_PAIR.publicKey } },
    ],
  ])("throws on %s rather than disabling push", (_, o) => {
    expect(() => resolveVapid({ subject: SUBJECT, configured, ...o })).toThrow(/resolveVapid/);
  });

  it("throws on a generator that returns a mismatched pair", () => {
    expect(() =>
      resolveVapid({
        subject: SUBJECT,
        keyFile: "/k.json",
        fs: memoryKeyFile(),
        generate: mismatched,
      }),
    ).toThrow(/malformed key pair/);
  });

  it("never logs the private key", () => {
    const logger = memoryLogger();
    resolveVapid({ subject: SUBJECT, keyFile: "/k.json", fs: memoryKeyFile(), generate, logger });
    resolveVapid({ subject: SUBJECT, configured, logger });
    const text = JSON.stringify(logger.lines);
    expect(text).not.toContain(PRIVATE_KEY);
    expect(text).not.toContain(OTHER_PAIR.privateKey);
  });

  describe("on the real disk", () => {
    let dir: string | undefined;
    afterEach(() => {
      if (dir !== undefined) rmSync(dir, { recursive: true, force: true });
    });

    it("writes a generated pair 0600, replacing a 0644 file without widening it", () => {
      dir = mkdtempSync(join(tmpdir(), "push-vapid-"));
      const path = join(dir, "keys", "vapid.json");
      const first = resolveVapid({ subject: SUBJECT, keyFile: path, fs: nodeKeyFile(), generate });
      expect(first.source).toBe("generated");
      expect(statSync(path).mode & 0o777).toBe(0o600);
      writeFileSync(path, "corrupt", { mode: 0o644 });
      const second = resolveVapid({ subject: SUBJECT, keyFile: path, fs: nodeKeyFile(), generate });
      expect(second.source).toBe("generated");
      expect(statSync(path).mode & 0o777).toBe(0o600);
      expect(resolveVapid({ subject: SUBJECT, keyFile: path, generate }).source).toBe("store");
    });
  });
});

describe("pushEnv", () => {
  const env = pushEnv("APP_");
  const load = (vars: Record<string, string>) =>
    env.load({ env: vars, readFile: () => err(ReadFailures.make("not_found", "none")) });
  const problems = (vars: Record<string, string>) => {
    const r = load(vars);
    return r.ok ? [] : r.error.problems.map((p) => `${p.kind}:${p.name}`);
  };
  const settings = (vars: Record<string, string>) => {
    const r = load(vars);
    if (!r.ok) throw new Error("expected a load");
    return vapidSettings(r.value.values, "APP_");
  };

  it("leaves push off when nothing is set", () => {
    expect(settings({})).toEqual({ ok: true, value: undefined });
  });

  it("loads keys, subject and key file into resolveVapid's settings", () => {
    const r = settings({
      APP_VAPID_SUBJECT: SUBJECT,
      APP_VAPID_KEY_FILE: "/data/vapid.json",
      APP_VAPID_PUBLIC_KEY: PUBLIC_KEY,
      APP_VAPID_PRIVATE_KEY: PRIVATE_KEY,
    });
    if (!r.ok || r.value === undefined) throw new Error("expected settings");
    expect(r.value.subject).toBe(SUBJECT);
    expect(r.value.keyFile).toBe("/data/vapid.json");
    expect(r.value.configured?.privateKey.reveal()).toBe(PRIVATE_KEY);
    expect(resolveVapid(r.value).source).toBe("config");
  });

  it("takes a subject with a key file alone", () => {
    const r = settings({ APP_VAPID_SUBJECT: SUBJECT, APP_VAPID_KEY_FILE: "/data/vapid.json" });
    expect(r.ok && r.value?.keyFile).toBe("/data/vapid.json");
  });

  it.each([
    [
      { APP_VAPID_PUBLIC_KEY: PUBLIC_KEY, APP_VAPID_SUBJECT: SUBJECT },
      "partial_group:APP_VAPID_PRIVATE_KEY",
    ],
    [{ APP_VAPID_KEY_FILE: "/data/vapid.json" }, "partial_group:APP_VAPID_SUBJECT"],
    [{ APP_VAPID_SUBJECT: "push@example.com" }, "invalid:APP_VAPID_SUBJECT"],
    [
      {
        APP_VAPID_SUBJECT: SUBJECT,
        APP_VAPID_PUBLIC_KEY: "short",
        APP_VAPID_PRIVATE_KEY: PRIVATE_KEY,
      },
      "invalid:APP_VAPID_PUBLIC_KEY",
    ],
  ])("reports a partial or malformed configuration: %j", (vars, expected) => {
    expect(problems(vars)).toContain(expected);
  });

  it.each([
    [
      "keys without a subject",
      { APP_VAPID_PUBLIC_KEY: PUBLIC_KEY, APP_VAPID_PRIVATE_KEY: PRIVATE_KEY },
      "missing:APP_VAPID_SUBJECT",
      "APP_VAPID_PUBLIC_KEY and APP_VAPID_PRIVATE_KEY are set but APP_VAPID_SUBJECT is not",
    ],
    [
      "a subject without keys or a key file",
      { APP_VAPID_SUBJECT: SUBJECT },
      "missing:APP_VAPID_KEY_FILE",
      "APP_VAPID_SUBJECT is set but neither APP_VAPID_KEY_FILE nor APP_VAPID_PUBLIC_KEY and APP_VAPID_PRIVATE_KEY are",
    ],
  ])(
    "reports %s as an env problem under the full names, not a bug",
    (_, vars, expected, message) => {
      const r = settings(vars);
      expect(r.ok ? [] : r.error.problems.map((p) => `${p.kind}:${p.name}`)).toEqual([expected]);
      expect(r.ok ? [] : r.error.problems.map((p) => p.message)).toEqual([message]);
      expect(r.ok ? undefined : r.error.kind).toBe("env_invalid");
    },
  );
});
