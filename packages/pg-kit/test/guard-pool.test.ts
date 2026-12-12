import { EventEmitter } from "node:events";
import { memoryLogger } from "@keel-kit/log/testing/logger";
import { describe, expect, it } from "vitest";
import { createPool, guardPool } from "../src/index.ts";
import { throwsInvariant } from "./support.ts";

describe("guardPool", () => {
  it("turns an idle client's error into a log line instead of a throw", () => {
    const unguarded = new EventEmitter();
    expect(() => unguarded.emit("error", new Error("terminated"))).toThrow("terminated");

    const logger = memoryLogger();
    const pool = guardPool(new EventEmitter(), logger);
    expect(() => pool.emit("error", new Error("terminated"))).not.toThrow();
    expect(logger.lines).toEqual([
      expect.objectContaining({ level: "warn", event: "pg.pool.idle_error" }),
    ]);
  });

  it("guards every client a pool opens, so a checked-out client's error is logged", () => {
    const logger = memoryLogger();
    const pool = guardPool(new EventEmitter(), logger);
    const client = new EventEmitter();
    pool.emit("connect", client);
    expect(() => client.emit("error", new Error("terminating connection"))).not.toThrow();
    expect(logger.lines).toEqual([
      expect.objectContaining({ level: "debug", event: "pg.client.error" }),
    ]);
  });

  it("guards a client itself, whose connect event carries no argument", () => {
    const logger = memoryLogger();
    const client = guardPool(new EventEmitter(), logger);
    expect(() => client.emit("connect")).not.toThrow();
    expect(() => client.emit("error", new Error("terminated"))).not.toThrow();
    expect(client.listenerCount("error")).toBe(1);
  });

  it("returns the same pool", () => {
    const pool = new EventEmitter();
    expect(guardPool(pool)).toBe(pool);
  });
});

describe("createPool", () => {
  it("passes the name, bounds, timeouts and search_path to pg, and guards the pool", async () => {
    const pool = createPool({
      url: "postgres://u:p@127.0.0.1:1/db",
      applicationName: "svc",
      max: 3,
      statementTimeoutMs: 5_000,
      searchPath: ["tenant_a", "public"],
    });
    expect(pool.options).toMatchObject({
      application_name: "svc",
      max: 3,
      connectionTimeoutMillis: 10_000,
      statement_timeout: 5_000,
      options: "-c search_path=tenant_a,public",
    });
    expect(pool.listenerCount("error")).toBe(1);
    expect(pool.listenerCount("connect")).toBe(1);
    await pool.end();
  });

  it("refuses a search_path entry that would need quoting", () => {
    throwsInvariant(() =>
      createPool({ url: "postgres://x", applicationName: "a", max: 1, searchPath: ["a b"] }),
    );
  });
});
