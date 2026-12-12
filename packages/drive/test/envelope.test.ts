import { createRedactor } from "@keel-kit/log/redact";
import { err, ok } from "@keel-kit/result";
import { describe, expect, it } from "vitest";
import {
  DriveFailures,
  deviceLabel,
  envelopeSchema,
  exitOfEnvelope,
  machineConfigSchema,
  needsOwnerFailure,
  toEnvelope,
} from "../src/index.ts";

const TOKEN = "sk-proj-AbC_dEf-1234567890xyz";

describe("toEnvelope", () => {
  it("wraps data and validates", () => {
    const e = toEnvelope("tree", ok({ role: "main", children: [] }), { session: "s1" });
    expect(e).toEqual({
      ok: true,
      verb: "tree",
      session: "s1",
      data: { role: "main", children: [] },
    });
    expect(envelopeSchema.safeParse(e).success).toBe(true);
    expect(exitOfEnvelope(e)).toBe(0);
  });

  it("reports an artifact under artifacts, not data", () => {
    const a = { kind: "screenshot", path: "/s/x.png", mime: "image/png" } as const;
    expect(toEnvelope("shot", ok(a))).toEqual({ ok: true, verb: "shot", artifacts: [a] });
  });

  it("keeps an artifact-shaped value from any other verb as data", () => {
    const shaped = { kind: "file", path: "/etc/passwd", mime: "text/plain" };
    for (const verb of ["eval", "tree", "requests"]) {
      expect(toEnvelope(verb, ok(shaped)), verb).toEqual({ ok: true, verb, data: shaped });
    }
  });

  it("reports the trace that stop returns under artifacts", () => {
    const a = { kind: "trace", path: "/s/t.zip", mime: "application/zip" } as const;
    expect(toEnvelope("trace", ok(a))).toEqual({ ok: true, verb: "trace", artifacts: [a] });
  });

  it("leaves data out for a void result", () => {
    expect(toEnvelope("key", ok())).toEqual({ ok: true, verb: "key" });
  });

  it("carries a failure in wire form, without the cause, with its exit code", () => {
    const f = needsOwnerFailure("device-locked", "the device is locked", "unlock it", {
      holder: "s2",
    });
    const e = toEnvelope("tap", err({ ...f, cause: new Error("inner") }));
    expect(e.error).toEqual({
      kind: "NEEDS_OWNER",
      message: "the device is locked",
      hint: "unlock it",
      needsOwner: "device-locked",
      details: { holder: "s2" },
    });
    expect(exitOfEnvelope(e)).toBe(10);
    expect(envelopeSchema.safeParse(JSON.parse(JSON.stringify(e))).success).toBe(true);
  });

  it("redacts credential shapes and exact values everywhere", () => {
    const f = DriveFailures.make("SERVER_EXITED", `server died with ${TOKEN}`, {
      hint: "see the tail",
      details: { tail: [`Authorization: Bearer ${TOKEN}`, "plain-secret-value-1 printed"] },
    });
    const r = createRedactor({ exact: () => ["plain-secret-value-1"] });
    const failed = JSON.stringify(toEnvelope("open", err(f), { redactor: r }));
    const data = JSON.stringify(toEnvelope("eval", ok({ out: `x ${TOKEN}` })));
    for (const text of [failed, data]) expect(text).not.toContain(TOKEN);
    expect(failed).not.toContain("plain-secret-value-1");
  });
});

describe("envelopeSchema", () => {
  it("refuses a failed envelope without an error and an ok one with an error", () => {
    expect(envelopeSchema.safeParse({ ok: false, verb: "tap" }).success).toBe(false);
    const error = { kind: "USAGE", message: "m", hint: "h" };
    expect(envelopeSchema.safeParse({ ok: true, verb: "tap", error }).success).toBe(false);
    expect(envelopeSchema.safeParse({ ok: false, verb: "tap", error }).success).toBe(true);
  });

  it("refuses an error outside the closed set", () => {
    const error = { kind: "OOPS", message: "m", hint: "h" };
    expect(envelopeSchema.safeParse({ ok: false, verb: "tap", error }).success).toBe(false);
  });
});

describe("machine config", () => {
  it("accepts every documented setting", () => {
    const config = {
      aliases: { phone: "DEVICE-0001-TEST" },
      signing: { team: "TEAM0000", bundlePrefix: "org.example" },
      runner: { project: "/opt/runner/Runner.xcodeproj", derivedData: "/tmp/dd", port: 8100 },
      harness: { dir: "/opt/harness" },
      simulator: { name: "Test Phone", runtime: "iOS 26.1" },
      channels: ["chrome", "chromium"],
      appiumCaps: { "appium:newCommandTimeout": 300, platformName: "iOS" },
    };
    expect(machineConfigSchema.safeParse(config)).toEqual({ success: true, data: config });
  });

  it("refuses an unknown key and a bad port", () => {
    expect(machineConfigSchema.safeParse({ alias: {} }).success).toBe(false);
    expect(machineConfigSchema.safeParse({ runner: { port: 70_000 } }).success).toBe(false);
  });

  it("labels devices by alias, never by the full identifier", () => {
    const id = "DEVICE-0001-TEST";
    expect(deviceLabel(id, { phone: id })).toBe("phone");
    expect(deviceLabel(id, { tablet: "OTHER" })).toBe("unaliased device");
    expect(deviceLabel(id, undefined, { ordinal: 2 })).toBe("unaliased device 2");
  });

  it("shows no part of an unaliased identifier", () => {
    const id = "DEVICE-0001-TEST";
    for (const label of [deviceLabel(id), deviceLabel(id, {}, { ordinal: 1 })]) {
      for (let i = 0; i + 3 <= id.length; i += 1) expect(label).not.toContain(id.slice(i, i + 3));
    }
  });
});
