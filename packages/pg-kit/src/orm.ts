// Adapters from an ORM handle to Queryable, so code written against Queryable joins the caller's
// Drizzle or Kysely transaction. Only types are imported from either ORM at load time: an app that uses
// one of them never needs the other installed.
import { InvariantError } from "@keel-kit/result";
import type { SQL } from "drizzle-orm";
import type { CompiledQuery, QueryResult } from "kysely";
import type { Queryable } from "./index.ts";

/** A Drizzle database or transaction: anything with `execute(sql)`. */
export interface DrizzleExecutor {
  execute(query: SQL): PromiseLike<unknown>;
}

/** Drizzle's `sql` tag, passed in so this entry loads without drizzle-orm. */
export interface DrizzleSqlTag {
  (strings: TemplateStringsArray, ...params: unknown[]): SQL;
  /** Binds a value as one parameter: an array stays one array parameter instead of a list. */
  param(value: unknown): unknown;
}

/** A Kysely instance or transaction. */
export interface KyselyExecutor {
  executeQuery<R>(query: CompiledQuery<R>): Promise<QueryResult<R>>;
}

const PLACEHOLDER = /\$(\d+)/g;

// oxlint-disable-next-line typescript/no-unnecessary-type-parameters -- the row type is the caller's claim, as in Queryable
function rowsOf<R>(result: unknown): { rows: R[]; rowCount: number | null } {
  // node-postgres returns a pg Result; postgres-js returns an array of rows with a count.
  if (Array.isArray(result)) {
    const count: unknown = Reflect.get(result, "count");
    return { rows: result, rowCount: typeof count === "number" ? count : result.length };
  }
  if (typeof result === "object" && result !== null) {
    const rows: unknown = Reflect.get(result, "rows");
    const rowCount: unknown = Reflect.get(result, "rowCount");
    if (Array.isArray(rows)) {
      return { rows, rowCount: typeof rowCount === "number" ? rowCount : null };
    }
  }
  throw new InvariantError("the Drizzle driver returned a result without rows");
}

/**
 * Runs Queryable calls through a Drizzle database or transaction. `$n` placeholders become bound
 * parameters of a `sql` template; a placeholder may repeat. `$n` inside a string literal or a
 * dollar-quoted body is read as a placeholder too, so pass such text as a parameter.
 */
export function fromDrizzle(tx: DrizzleExecutor, sqlTag: DrizzleSqlTag): Queryable {
  return {
    // oxlint-disable-next-line typescript/no-unnecessary-type-parameters -- the row type is the caller's claim, as in Queryable
    async query<R = Record<string, unknown>>(text: string, params?: unknown[]) {
      const values = params ?? [];
      const strings: string[] = [];
      const bound: unknown[] = [];
      let last = 0;
      for (const match of text.matchAll(PLACEHOLDER)) {
        const index = Number(match[1]) - 1;
        if (index < 0 || index >= values.length) {
          throw new InvariantError(`placeholder ${match[0]} has no parameter`);
        }
        strings.push(text.slice(last, match.index));
        bound.push(sqlTag.param(values[index]));
        last = match.index + match[0].length;
      }
      strings.push(text.slice(last));
      const template: TemplateStringsArray = Object.assign([...strings], { raw: [...strings] });
      return rowsOf<R>(await tx.execute(sqlTag(template, ...bound)));
    },
  };
}

/**
 * Runs Queryable calls through a Kysely instance or transaction as raw compiled queries. kysely is
 * loaded on the first query. `rowCount` is the affected-row count of an INSERT, UPDATE, DELETE or
 * MERGE, and the number of rows otherwise.
 */
export function fromKysely(db: KyselyExecutor): Queryable {
  return {
    // oxlint-disable-next-line typescript/no-unnecessary-type-parameters -- the row type is the caller's claim, as in Queryable
    async query<R = Record<string, unknown>>(text: string, params?: unknown[]) {
      const { CompiledQuery } = await import("kysely");
      const result = await db.executeQuery<R>(CompiledQuery.raw(text, params ?? []));
      const affected = result.numAffectedRows;
      return {
        rows: result.rows,
        rowCount: affected === undefined ? result.rows.length : Number(affected),
      };
    },
  };
}
