import { describe, expect, it } from "vitest";
import type { Queryable } from "../src/index.ts";
import { invalidIndexes } from "../src/migrate.ts";
import { rowsOf } from "./support.ts";

describe("invalidIndexes", () => {
  it("reads INVALID indexes from pg_index, schema-qualified and in name order", async () => {
    const seen: string[] = [];
    const q: Queryable = {
      async query(text) {
        seen.push(text);
        return {
          rows: rowsOf([{ name: "app.items_name" }, { name: '"Odd".ix' }]),
          rowCount: 2,
        };
      },
    };
    expect(await invalidIndexes(q)).toEqual(["app.items_name", '"Odd".ix']);
    expect(seen).toHaveLength(1);
    const text = seen[0] ?? "";
    expect(text).toContain("not i.indisvalid");
    expect(text).toContain("quote_ident(n.nspname) || '.' || quote_ident(c.relname)");
    expect(text).toContain("order by 1");
  });

  it("gives an empty list when every index is valid", async () => {
    const q: Queryable = { query: async () => ({ rows: [], rowCount: 0 }) };
    expect(await invalidIndexes(q)).toEqual([]);
  });

  it("lets a failed query reject, so a drift check does not pass silently", async () => {
    const q: Queryable = {
      query: async () => {
        throw new Error("Connection terminated unexpectedly");
      },
    };
    await expect(invalidIndexes(q)).rejects.toThrow("Connection terminated");
  });
});
