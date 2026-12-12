import { sql } from "drizzle-orm";
import type { NodePgDatabase } from "drizzle-orm/node-postgres";
import type { Kysely } from "kysely";
import { describe, expect, expectTypeOf, it } from "vitest";
import {
  type DrizzleExecutor,
  type DrizzleSqlTag,
  fromDrizzle,
  fromKysely,
  type KyselyExecutor,
} from "../src/orm.ts";
import { throwsInvariant } from "./support.ts";

describe("fromDrizzle", () => {
  it("accepts Drizzle's own sql tag and database", () => {
    expectTypeOf(sql).toExtend<DrizzleSqlTag>();
    expectTypeOf<NodePgDatabase>().toExtend<DrizzleExecutor>();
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
  it("accepts a Kysely instance", () => {
    expectTypeOf<Kysely<Record<string, never>>>().toExtend<KyselyExecutor>();
  });

  it("runs the text and parameters as a raw compiled query", async () => {
    const seen: { sql: string; parameters: readonly unknown[] }[] = [];
    const q = fromKysely({
      async executeQuery(query) {
        seen.push({ sql: query.sql, parameters: query.parameters });
        return { rows: [], numAffectedRows: 3n };
      },
    });
    expect(await q.query("delete from t where id = $1", [7])).toEqual({ rows: [], rowCount: 3 });
    expect(seen).toEqual([{ sql: "delete from t where id = $1", parameters: [7] }]);
  });
});
