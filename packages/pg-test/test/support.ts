// Shared by this package's tests: a pg Client on a URL, and the server's maintenance URL from a clone's.
import type { Clock } from "@keel-kit/base";
import { Client } from "pg";
import { databaseUrl } from "../src/server.ts";

/** The admin URL of the server a clone lives on, pointed at the maintenance database. */
export function adminUrlOf(cloneUrl: string): string {
  return databaseUrl(cloneUrl, "postgres");
}

/** The database name in a URL, as pg reads it. */
export function databaseOf(url: string): string {
  const database: unknown = new Client({ connectionString: url }).database;
  if (typeof database !== "string") throw new Error("the URL names no database");
  return database;
}

/** A real clock that runs `factor` times faster than the system's: its time and its timers alike. */
export function fastClock(factor: number): Clock {
  const start = Date.now();
  return {
    now: () => start + (Date.now() - start) * factor,
    setTimeout(fn, ms) {
      const handle = setTimeout(fn, Math.max(0, ms) / factor);
      return () => clearTimeout(handle);
    },
  };
}

/** Opens a client; the caller ends it. Errors after a forced disconnect are swallowed. */
export async function client(url: string): Promise<Client> {
  const c = new Client({ connectionString: url });
  c.on("error", () => {});
  await c.connect();
  return c;
}

/** Runs fn on a fresh client and ends it. */
export async function withDb<T>(url: string, fn: (c: Client) => Promise<T>): Promise<T> {
  const c = await client(url);
  try {
    return await fn(c);
  } finally {
    await c.end().catch(() => {});
  }
}

/** A short unique suffix for names a test creates, so files and reruns never collide. */
export function unique(): string {
  return `${Date.now().toString(36)}${Math.floor(Math.random() * 36 ** 4).toString(36)}`;
}
