// Returning a reused clone to its just-migrated state: the template's seed rows and sequence positions are
// read once, and a reset empties the chosen schemas, puts those rows back and rewinds the sequences.
// Every name comes from the catalog and is quoted by the server (quote_ident), so a reset is correct
// whatever the search_path of its connection and whatever the app called its schemas.
import type { Queryable } from "@keel-kit/pg-kit";

/** The rows one table held when its migrations finished, as Postgres's own JSON of them. */
export interface SeedTable {
  schema: string;
  /** schema.table, quoted as quote_ident quotes. */
  qualified: string;
  /** The columns that can be inserted into (not generated), quoted and comma-separated. */
  columns: string;
  json: string;
}

/** A sequence's position in the template, restored with setval. */
export interface SeedSequence {
  schema: string;
  qualified: string;
  /** Null when the sequence was never called. */
  lastValue: string | null;
}

export interface Seeds {
  /** Every user schema of the template. */
  schemas: string[];
  tables: SeedTable[];
  sequences: SeedSequence[];
}

const USER_SCHEMA = `n.nspname not like 'pg\\_%' and n.nspname <> 'information_schema'`;

/**
 * Reads the template's user schemas, non-empty tables and sequence positions. Each table's rows are read
 * with ONLY, so a parent in an inheritance tree holds its own rows and not its children's.
 */
export async function captureSeeds(q: Queryable): Promise<Seeds> {
  const schemas = await q.query<{ name: string }>(
    `select n.nspname as name from pg_namespace n where ${USER_SCHEMA} order by 1`,
  );
  const tables = await q.query<{ schema: string; qualified: string; columns: string }>(
    `select n.nspname as schema, quote_ident(n.nspname) || '.' || quote_ident(c.relname) as qualified,
            (select string_agg(quote_ident(a.attname), ', ' order by a.attnum) from pg_attribute a
              where a.attrelid = c.oid and a.attnum > 0 and not a.attisdropped and a.attgenerated = '') as columns
       from pg_class c join pg_namespace n on n.oid = c.relnamespace
      where c.relkind = 'r' and ${USER_SCHEMA}
      order by 1, 2`,
  );
  const out: SeedTable[] = [];
  for (const t of tables.rows) {
    const { rows } = await q.query<{ n: number; json: string }>(
      `select count(*)::int as n, coalesce(json_agg(t), '[]'::json)::text as json from only ${t.qualified} t`,
    );
    const row = rows[0];
    if (row === undefined || row.n === 0) continue;
    out.push({ ...t, json: row.json });
  }
  const sequences = await q.query<SeedSequence>(
    `select schemaname as schema, quote_ident(schemaname) || '.' || quote_ident(sequencename) as qualified,
            last_value::text as "lastValue"
       from pg_sequences where schemaname not like 'pg\\_%' and schemaname <> 'information_schema'
      order by 1, 2`,
  );
  return { schemas: schemas.rows.map((r) => r.name), tables: out, sequences: sequences.rows };
}

export type ResetSchemas = readonly string[] | { prefix: string };

/**
 * Every table the truncate of `schemas` reaches: their plain and partitioned tables, and, followed to the
 * end, the tables that hold a foreign key into a reached table (TRUNCATE ... CASCADE empties them) and the
 * children of a reached table (a truncate without ONLY empties them), wherever their schema is.
 */
const REACHED_TABLES = `
  with recursive reach(oid) as (
    select c.oid from pg_class c join pg_namespace n on n.oid = c.relnamespace
     where c.relkind in ('r', 'p') and n.nspname = any($1::text[])
    union
    select e.child from reach r join (
      select conrelid as child, confrelid as parent from pg_constraint where contype = 'f'
      union all
      select inhrelid, inhparent from pg_inherits
    ) e on e.parent = r.oid
  )
  select r.oid::text as oid, n.nspname as schema,
         quote_ident(n.nspname) || '.' || quote_ident(c.relname) as qualified
    from reach r join pg_class c on c.oid = r.oid join pg_namespace n on n.oid = c.relnamespace
   where c.relkind in ('r', 'p')
   order by 3`;

/**
 * Resets a clone in one transaction:
 * - with `{ prefix }`, every schema whose name starts with the prefix; those the template did not have
 *   (planes a test created) are dropped, the others reset;
 * - with a list, exactly the listed schemas.
 * A reset empties every table of those schemas, and every table the truncate reaches outside them (one that
 * holds a foreign key into an emptied table, or inherits from one), so those are reset too: the template's
 * seed rows go back into every emptied table when `reseed` is set, each sequence of the schemas and each
 * sequence owned by an emptied table is rewound to its template position (one the template did not have to
 * its start), and populated materialized views of the schemas involved are refreshed. Seed rows go back with
 * triggers and foreign-key checks off (session_replication_role = replica), so their order does not matter;
 * that needs a superuser, which the harness's admin connection is. Without `reseed` every emptied table is
 * left empty, a migration ledger included.
 */
export async function resetDatabase(
  q: Queryable,
  o: { schemas: ResetSchemas; reseed: boolean; seeds: Seeds },
): Promise<void> {
  await q.query("begin");
  try {
    const present = await q.query<{ name: string; quoted: string }>(
      `select nspname as name, quote_ident(nspname) as quoted from pg_namespace n where ${USER_SCHEMA}`,
    );
    const inTemplate = new Set(o.seeds.schemas);
    const prefix = "prefix" in o.schemas ? o.schemas.prefix : undefined;
    const listed = "prefix" in o.schemas ? [] : o.schemas;
    const wanted = (name: string): boolean =>
      prefix === undefined ? listed.includes(name) : name.startsWith(prefix);
    const targets: string[] = [];
    for (const s of present.rows) {
      if (!wanted(s.name)) continue;
      if (prefix !== undefined && !inTemplate.has(s.name)) {
        await q.query(`drop schema ${s.quoted} cascade`);
      } else targets.push(s.name);
    }
    if (targets.length === 0) {
      await q.query("commit");
      return;
    }
    const tables = await q.query<{ oid: string; schema: string; qualified: string }>(
      REACHED_TABLES,
      [targets],
    );
    const emptied = new Set(tables.rows.map((t) => t.qualified));
    const involved = [...new Set([...targets, ...tables.rows.map((t) => t.schema)])];
    if (tables.rows.length > 0) {
      await q.query(`truncate ${tables.rows.map((t) => t.qualified).join(", ")} cascade`);
    }
    if (o.reseed) {
      await q.query("set local session_replication_role = replica");
      for (const t of o.seeds.tables) {
        if (!emptied.has(t.qualified)) continue;
        await q.query(
          `insert into ${t.qualified} (${t.columns}) overriding system value
           select ${t.columns} from json_populate_recordset(null::${t.qualified}, $1::json)`,
          [t.json],
        );
      }
      await q.query("set local session_replication_role = origin");
    }
    const sequences = await q.query<{ qualified: string }>(
      `select quote_ident(n.nspname) || '.' || quote_ident(s.relname) as qualified
         from pg_class s join pg_namespace n on n.oid = s.relnamespace
        where s.relkind = 'S'
          and (n.nspname = any($1::text[])
               or exists (select 1 from pg_depend d
                           where d.classid = 'pg_class'::regclass and d.objid = s.oid
                             and d.refclassid = 'pg_class'::regclass and d.deptype in ('a', 'i')
                             and d.refobjid = any($2::oid[])))
        order by 1`,
      [targets, tables.rows.map((t) => t.oid)],
    );
    const known = new Map(o.seeds.sequences.map((s) => [s.qualified, s.lastValue]));
    for (const { qualified } of sequences.rows) {
      const last = known.get(qualified);
      if (last === undefined || last === null || !o.reseed) {
        await q.query(`alter sequence ${qualified} restart`);
      } else {
        await q.query("select setval($1::regclass, $2::bigint, true)", [qualified, last]);
      }
    }
    // In creation order, so a view over another view sees it refreshed.
    const views = await q.query<{ qualified: string }>(
      `select quote_ident(schemaname) || '.' || quote_ident(matviewname) as qualified
         from pg_matviews where schemaname = any($1::text[]) and ispopulated
        order by (quote_ident(schemaname) || '.' || quote_ident(matviewname))::regclass::oid`,
      [involved],
    );
    for (const v of views.rows) await q.query(`refresh materialized view ${v.qualified}`);
    await q.query("commit");
  } catch (e) {
    await q.query("rollback").catch(() => {});
    throw e;
  }
}
