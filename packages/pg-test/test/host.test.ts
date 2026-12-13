import { afterEach, describe, expect, it, vi } from "vitest";
import { assertLocalHost } from "../src/index.ts";

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("assertLocalHost", () => {
  it.each([
    "postgres://u:p@localhost:5432/db",
    "postgres://u:p@LOCALHOST/db",
    "postgres://u:p@127.0.0.1:5432/db",
    "postgres://u:p@127.10.20.30/db",
    "postgres://u:p@[::1]:5432/db",
    "postgres://u:p@[0:0:0:0:0:0:0:1]/db",
    "postgres://u:p@[::ffff:127.0.0.1]/db",
    "postgres://u@/db?host=/var/run/postgresql",
    "postgres://u@%2Ftmp%2Fpg/db",
    "postgres://evil.example.com:p@127.0.0.1/db",
  ])("accepts %s", (url) => {
    expect(assertLocalHost(url, false).ok).toBe(true);
  });

  it.each([
    ["postgres://u:p@db.example.com/db", "db.example.com"],
    ["postgres://u:p@127.0.0.1.evil.example.com/db", "127.0.0.1.evil.example.com"],
    ["postgres://u:p@10.0.0.5/db", "10.0.0.5"],
    ["postgres://u:p@127.1/db", "127.1"],
    ["postgres://u:p@0177.0.0.1/db", "0177.0.0.1"],
    ["postgres://u:p@[::2]/db", "[::2]"],
    ["postgres://u:p@[::ffff:10.0.0.1]/db", "[::ffff:a00:1]"],
    ["postgres://u:p@localhost./db", "localhost."],
    ["postgres://u:p@LOCALHOST./db", "LOCALHOST."],
    ["postgres://u:p@localhost.example.com/db", "localhost.example.com"],
    ["postgres://u:p@sub.localhost/db", "sub.localhost"], // leak-ok: a connection URL with userinfo, not an address
    ["postgres://u:p@sub.localhost./db", "sub.localhost."], // leak-ok: a connection URL with userinfo, not an address
    ["postgres://u:p@127.0.0.1/db?host=db.example.com", "db.example.com"],
    ["postgres://u:p@127.0.0.1@db.example.com/db", "db.example.com"],
  ])("refuses %s as %s", (url, host) => {
    const r = assertLocalHost(url, false);
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.error.kind).toBe("remote_host");
    expect(r.error.host.replace(/^\[|\]$/g, "")).toBe(host.replace(/^\[|\]$/g, ""));
    expect(r.error.message).not.toContain(":p@");
  });

  it.each(["not a url", "db.example.com", "localhost", "127.0.0.1:5432/db", ""])(
    "refuses %j as unreadable without naming a host it does not contain",
    (url) => {
      const r = assertLocalHost(url, false);
      expect(r.ok).toBe(false);
      if (r.ok) return;
      expect(r.error.kind).toBe("remote_host");
      expect(r.error.host).toBe("<unreadable url>");
      expect(r.error.message).not.toMatch(/\bbase\b/);
      expect(r.error.message).toContain("postgres://host/db");
    },
  );

  it("judges an empty host by the PGHOST fallback pg would use", () => {
    vi.stubEnv("PGHOST", "db.example.com");
    expect(assertLocalHost("postgres:///db", false).ok).toBe(false);
    vi.stubEnv("PGHOST", "127.0.0.1");
    expect(assertLocalHost("postgres:///db", false).ok).toBe(true);
  });

  it("allows a remote host only with allowRemote", () => {
    expect(assertLocalHost("postgres://u:p@db.example.com/db", true).ok).toBe(true);
  });
});
