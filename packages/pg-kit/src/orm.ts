// Adapters from an ORM handle to Queryable, so code written against Queryable joins the caller's
// Drizzle or Kysely transaction. Neither ORM is imported, not even for types: the shapes below are what
// the adapters use, and the real Drizzle and Kysely types satisfy them. So the declarations of this entry
// typecheck in an app that installs only one ORM, and kysely is loaded on the first fromKysely query.
import { InvariantError } from "@keel-kit/result";
import type { Queryable } from "./index.ts";

/** A Drizzle `SQL` object, as Drizzle's `sql` tag returns it: anything with `getSQL()`. */
export interface DrizzleQuery {
  getSQL(): unknown;
}

/**
 * A Drizzle database or transaction: anything with `execute(sql)`. The parameter names both shapes
 * Drizzle's own `execute` takes, so its signature matches; fromDrizzle only ever passes a `sql` result.
 */
export interface DrizzleExecutor {
  execute(query: DrizzleQuery | string): PromiseLike<unknown>;
}

/** Drizzle's `sql` tag, passed in so this entry loads without drizzle-orm. */
export interface DrizzleSqlTag {
  (strings: TemplateStringsArray, ...params: unknown[]): DrizzleQuery;
  /** Binds a value as one parameter: an array stays one array parameter instead of a list. */
  param(value: unknown): unknown;
}

/** A Kysely `CompiledQuery`, as `CompiledQuery.raw` builds it. */
export interface KyselyCompiledQuery {
  readonly sql: string;
  readonly parameters: readonly unknown[];
  readonly query: unknown;
  readonly queryId: unknown;
}

/** A Kysely query builder or raw query: anything that compiles to a `CompiledQuery`. */
export interface KyselyCompilable {
  compile(): KyselyCompiledQuery;
}

/** A Kysely `QueryResult`: the rows and, for a write, the affected-row count. */
export interface KyselyQueryResult<R> {
  readonly rows: R[];
  readonly numAffectedRows?: bigint;
}

/**
 * A Kysely instance or transaction. The parameter names both shapes Kysely's own `executeQuery` takes,
 * so its signature matches; fromKysely only ever passes a compiled query.
 */
export interface KyselyExecutor {
  executeQuery<R>(query: KyselyCompiledQuery | KyselyCompilable): Promise<KyselyQueryResult<R>>;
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
