import { isInvariantError } from "@keel-kit/result";
import { describe, expect, it } from "vitest";
import { ledgerApplier } from "../src/migrate.ts";
import { ensureSchema, schemaNameFor } from "../src/plane.ts";
import { throwsInvariant } from "./support.ts";

describe("schemaNameFor", () => {
  it("lower-cases the id and replaces everything outside [a-z0-9]", () => {
    expect(schemaNameFor("acct", "Tenant-42.é")).toBe("acct_tenant_42__");
  });

  it("keeps a name of 54 bytes untouched", () => {
    const id = "x".repeat(54 - "acct_".length);
    expect(schemaNameFor("acct", id)).toBe(`acct_${id}`);
  });

  it("shortens a name of 55 bytes to 63 with the hash suffix", () => {
    const name = schemaNameFor("acct", "x".repeat(55 - "acct_".length));
    expect(name).toMatch(/^acct_x{49}_[0-9a-f]{8}$/);
  });

  it("truncates a long name to 63 bytes with a stable hash suffix", () => {
    // Recorded value: a change here renames every tenant schema with a long id.
    expect(schemaNameFor("acct", "y".repeat(100))).toBe(`acct_${"y".repeat(49)}_56846f2d`);
  });

  it("never gives a kept name equal to another id's shortened name", () => {
    // This id maps to exactly the 63-byte shortened name of "y" x 100.
    const lookalike = `${"y".repeat(49)}_56846f2d`;
    expect(schemaNameFor("acct", lookalike)).not.toBe(schemaNameFor("acct", "y".repeat(100)));
  });

  it("keeps two long ids with a shared beginning apart", () => {
    const shared = "z".repeat(80);
    const a = schemaNameFor("acct", `${shared}a`);
    const b = schemaNameFor("acct", `${shared}b`);
    expect(a).not.toBe(b);
    expect(a.length).toBe(63);
    expect(b.length).toBe(63);
  });

  it("maps long ids that differ only in case to one schema, as short ones", () => {
    expect(schemaNameFor("acct", "Q".repeat(70))).toBe(schemaNameFor("acct", "q".repeat(70)));
  });

  it("refuses a prefix that is not an identifier or leaves no room", () => {
    throwsInvariant(() => schemaNameFor("Acct", "1"));
    throwsInvariant(() => schemaNameFor("a".repeat(53), "1"));
    throwsInvariant(() => schemaNameFor("acct", ""));
    expect(schemaNameFor("a".repeat(52), "1")).toBe(`${"a".repeat(52)}_1`);
  });

  it("names the 52-byte limit in its message", () => {
    expect(() => schemaNameFor("Acct", "1")).toThrow(/at most 52 bytes/);
  });

  it("refuses a pg_ prefix, which Postgres reserves for schema names", () => {
    throwsInvariant(() => schemaNameFor("pg_t", "a"));
    expect(schemaNameFor("pgt", "a")).toBe("pgt_a");
  });

  it("refuses the prefix pg, whose every name would start with pg_, and says why", () => {
    throwsInvariant(() => schemaNameFor("pg", "acme"));
    expect(() => schemaNameFor("pg", "acme")).toThrow(/starting with pg_, which Postgres reserves/);
  });
});

describe("schemas pg-kit creates", () => {
  const untouched = {
    query: () => Promise.reject(new Error("no query expected")),
  };

  it("refuses a pg_ name before any query", async () => {
    const thrown = await ensureSchema(untouched, "pg_t_a").then(
      () => undefined,
      (e: unknown) => e,
    );
    expect(isInvariantError(thrown)).toBe(true);
    throwsInvariant(() => ledgerApplier({ migrations: [], ledger: "pg_meta.migrations" }));
    expect(ledgerApplier({ migrations: [], ledger: "meta.pg_migrations" }).name).toBe(
      "ledger:meta.pg_migrations",
    );
  });
});
