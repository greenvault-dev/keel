import { readFileSync } from "node:fs";
import { sql } from "drizzle-orm";
import type { NodePgDatabase } from "drizzle-orm/node-postgres";
import type { Kysely, Transaction } from "kysely";
import { describe, expect, expectTypeOf, it } from "vitest";
import type { Queryable } from "../src/index.ts";
import {
  type DrizzleExecutor,
  type DrizzleSqlTag,
  fromDrizzle,
  fromKysely,
  type KyselyExecutor,
} from "../src/orm.ts";
import { throwsInvariant } from "./support.ts";

// Never called: their bodies are checked by the compiler only.
function drizzleTypeChecks(db: Kysely<Record<string, never>>): Queryable {
  // @ts-expect-error a Kysely handle is not a Drizzle database
  return fromDrizzle(db, sql);
}

function kyselyTypeChecks(
  trx: Transaction<{ t: { id: number } }>,
  db: NodePgDatabase,
): Queryable[] {
  return [
    fromKysely(trx),
    // @ts-expect-error a Drizzle database is not a Kysely handle
    fromKysely(db),
  ];
}

describe("./orm declarations", () => {
  // An app installs one ORM: a static import of either, even `import type`, would land in orm.d.ts and
  // fail to resolve there. Only the dynamic `await import("kysely")` in fromKysely's body may name one.
  it("import neither drizzle-orm nor kysely", () => {
    const source = readFileSync(new URL("../src/orm.ts", import.meta.url), "utf8");
    const imported = [...source.matchAll(/^\s*(?:import|export)\b[^;]*?\bfrom\s+"([^"]+)"/gm)].map(
      (m) => m[1],
    );
    expect(imported.length).toBeGreaterThan(0);
    expect(imported.filter((s) => /^(drizzle-orm|kysely)(\/|$)/.test(s ?? ""))).toEqual([]);
    expect(source).not.toMatch(/import\(\s*"drizzle-orm/);
    const kyselyImports = [...source.matchAll(/(\bawait\s+)?import\(\s*"kysely/g)];
    expect(kyselyImports.map((m) => m[1] !== undefined)).toEqual([true]);
  });
});

describe("fromDrizzle", () => {
  it("accepts Drizzle's own sql tag and database, and refuses a Kysely handle", () => {
    expectTypeOf(sql).toExtend<DrizzleSqlTag>();
    expectTypeOf<NodePgDatabase>().toExtend<DrizzleExecutor>();
    expect(typeof drizzleTypeChecks).toBe("function");
  });

  it("binds each placeholder as one parameter, repeats included", async () => {
    const captured: { strings: readonly string[]; values: unknown[] }[] = [];
    const tag: DrizzleSqlTag = Object.assign(
      (strings: TemplateStringsArray, ...values: unknown[]) => {
        captured.push({ strings: [...strings], values });
        return sql`select 1`;
      },
      { param: (v: unknown) => ({ bound: v }) },
    );
    const q = fromDrizzle({ execute: async () => ({ rows: [{ a: 1 }], rowCount: 1 }) }, tag);
    const result = await q.query("insert into t values ($1, $2, $1, $10)", [
      ["x"],
      2,
      3,
      4,
      5,
      6,
      7,
      8,
      9,
      "ten",
    ]);
    expect(result).toEqual({ rows: [{ a: 1 }], rowCount: 1 });
    expect(captured).toEqual([
      {
        strings: ["insert into t values (", ", ", ", ", ", ", ")"],
        values: [{ bound: ["x"] }, { bound: 2 }, { bound: ["x"] }, { bound: "ten" }],
      },
    ]);
  });

  it("treats a placeholder without a parameter as a bug", async () => {
    const q = fromDrizzle({ execute: async () => ({ rows: [], rowCount: 0 }) }, sql);
    const thrown = await q.query("select $2", [1]).catch((e: unknown) => e);
    throwsInvariant(() => {
      throw thrown;
    });
  });
});

describe("fromKysely", () => {
  it("accepts a Kysely instance and transaction, and refuses a Drizzle database", () => {
    expectTypeOf<Kysely<Record<string, never>>>().toExtend<KyselyExecutor>();
    expectTypeOf<Transaction<Record<string, never>>>().toExtend<KyselyExecutor>();
    expect(typeof kyselyTypeChecks).toBe("function");
  });

  it("runs the text and parameters as a raw compiled query", async () => {
    const seen: { sql: string; parameters: readonly unknown[] }[] = [];
    const q = fromKysely({
      async executeQuery(query) {
        if (!("sql" in query)) throw new Error("fromKysely passes a compiled query");
        seen.push({ sql: query.sql, parameters: query.parameters });
        return { rows: [], numAffectedRows: 3n };
      },
    });
    expect(await q.query("delete from t where id = $1", [7])).toEqual({ rows: [], rowCount: 3 });
    expect(seen).toEqual([{ sql: "delete from t where id = $1", parameters: [7] }]);
  });
});
