// The catalog gates: a sorted text snapshot of the migrated schemas held to a committed file, row-level
// security coverage, and the INVALID index check (pg-kit owns that query; it is re-exported here).
import { createHash } from "node:crypto";
import { fileURLToPath } from "node:url";
import { compareSnapshot, type SnapshotFailure, snapshotFlags } from "@keel-kit/guards/snapshot";
import type { Queryable } from "@keel-kit/pg-kit";
import { InvariantError, type Result } from "@keel-kit/result";

export { invalidIndexes } from "@keel-kit/pg-kit/migrate";

/** Named schemas, or every schema starting with `prefix`, folded under the one name `as`. */
export type SnapshotSchemas = readonly string[] | { prefix: string; as: string };

const byCodePoint = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

/** A grantee as the catalog stores it: 0 is PUBLIC. */
const GRANTEE = `case when a.grantee = 0 then 'public' else quote_ident(pg_get_userbyid(a.grantee)) end
            || case when a.is_grantable then ' with grant option' else '' end`;

/**
 * One query per object kind, each returning (schema, relation, line); relation '' holds schema-level
 * objects. Read from pg_catalog, which unlike information_schema has materialized views, index definitions,
 * policies, row-level security flags, partition bounds and privileges. A privilege the owner holds on its
 * own object is left out: it follows from ownership, and the owner's name differs between servers.
 */
const QUERIES: readonly string[] = [
  `select n.nspname as schema, c.relname as relation,
          case c.relkind when 'r' then 'table' when 'p' then 'partitioned table' when 'v' then 'view'
            when 'm' then 'materialized view' when 'S' then 'sequence' when 'f' then 'foreign table' end
          || case when c.relrowsecurity then ' rls' else '' end
          || case when c.relforcerowsecurity then ' force-rls' else '' end as line
     from pg_class c join pg_namespace n on n.oid = c.relnamespace
    where n.nspname = any($1) and c.relkind in ('r', 'p', 'v', 'm', 'S', 'f')`,
  `select n.nspname as schema, c.relname as relation,
          'column ' || quote_ident(a.attname) || ' ' || format_type(a.atttypid, a.atttypmod)
            || case when a.attnotnull then ' not null' else '' end
            || case when a.attidentity <> '' then ' identity ' || a.attidentity::text else '' end
            || coalesce(case when a.attgenerated <> '' then ' generated as ' else ' default ' end
                 || pg_get_expr(d.adbin, d.adrelid), '') as line
     from pg_attribute a
     join pg_class c on c.oid = a.attrelid
     join pg_namespace n on n.oid = c.relnamespace
     left join pg_attrdef d on d.adrelid = a.attrelid and d.adnum = a.attnum
    where n.nspname = any($1) and c.relkind in ('r', 'p', 'v', 'm', 'f')
      and a.attnum > 0 and not a.attisdropped`,
  `select n.nspname as schema, c.relname as relation,
          'constraint ' || quote_ident(k.conname) || ' ' || pg_get_constraintdef(k.oid) as line
     from pg_constraint k
     join pg_class c on c.oid = k.conrelid
     join pg_namespace n on n.oid = c.relnamespace
    where n.nspname = any($1)`,
  `select schemaname as schema, tablename as relation,
          'index ' || quote_ident(indexname) || ' ' || indexdef as line
     from pg_indexes where schemaname = any($1)`,
  `select n.nspname as schema, c.relname as relation,
          'trigger ' || quote_ident(t.tgname) || ' ' || pg_get_triggerdef(t.oid) as line
     from pg_trigger t
     join pg_class c on c.oid = t.tgrelid
     join pg_namespace n on n.oid = c.relnamespace
    where n.nspname = any($1) and not t.tgisinternal`,
  `select schemaname as schema, tablename as relation,
          'policy ' || quote_ident(policyname) || ' ' || permissive || ' ' || cmd
            || ' to ' || array_to_string(roles, ',')
            || coalesce(' using (' || qual || ')', '') || coalesce(' with check (' || with_check || ')', '') as line
     from pg_policies where schemaname = any($1)`,
  `select n.nspname as schema, c.relname as relation, 'definition ' || pg_get_viewdef(c.oid) as line
     from pg_class c join pg_namespace n on n.oid = c.relnamespace
    where n.nspname = any($1) and c.relkind in ('v', 'm')`,
  `select n.nspname as schema, c.relname as relation, 'partition by ' || pg_get_partkeydef(c.oid) as line
     from pg_class c join pg_namespace n on n.oid = c.relnamespace
    where n.nspname = any($1) and c.relkind = 'p'`,
  `select n.nspname as schema, c.relname as relation,
          case when c.relispartition then 'partition of ' else 'inherits ' end
            || quote_ident(pn.nspname) || '.' || quote_ident(p.relname)
            || case when c.relispartition then ' ' || pg_get_expr(c.relpartbound, c.oid) else '' end as line
     from pg_inherits i
     join pg_class c on c.oid = i.inhrelid
     join pg_namespace n on n.oid = c.relnamespace
     join pg_class p on p.oid = i.inhparent
     join pg_namespace pn on pn.oid = p.relnamespace
    where n.nspname = any($1) and c.relkind in ('r', 'p', 'f')`,
  `select n.nspname as schema, c.relname as relation,
          'grant ' || a.privilege_type || ' to ' || ${GRANTEE} as line
     from pg_class c join pg_namespace n on n.oid = c.relnamespace, aclexplode(c.relacl) a
    where n.nspname = any($1) and c.relkind in ('r', 'p', 'v', 'm', 'S', 'f') and a.grantee <> c.relowner`,
  `select n.nspname as schema, c.relname as relation,
          'grant ' || a.privilege_type || ' (' || quote_ident(att.attname) || ') to ' || ${GRANTEE} as line
     from pg_attribute att
     join pg_class c on c.oid = att.attrelid
     join pg_namespace n on n.oid = c.relnamespace, aclexplode(att.attacl) a
    where n.nspname = any($1) and att.attnum > 0 and not att.attisdropped and a.grantee <> c.relowner`,
  `select n.nspname as schema, '' as relation,
          'schema grant ' || a.privilege_type || ' to ' || ${GRANTEE} as line
     from pg_namespace n, aclexplode(n.nspacl) a
    where n.nspname = any($1) and a.grantee <> n.nspowner`,
  `select n.nspname as schema, '' as relation,
          'function ' || quote_ident(p.proname) || '(' || pg_get_function_identity_arguments(p.oid) || ') '
            || coalesce(pg_get_function_result(p.oid), '') as line, p.prosrc as body
     from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = any($1)`,
  `select n.nspname as schema, '' as relation,
          'type ' || quote_ident(t.typname) || ' ' || case t.typtype
            when 'e' then 'enum (' || coalesce((select string_agg(quote_literal(e.enumlabel), ', ' order by e.enumsortorder)
                                                  from pg_enum e where e.enumtypid = t.oid), '') || ')'
            when 'd' then 'domain ' || format_type(t.typbasetype, t.typtypmod)
              || case when t.typnotnull then ' not null' else '' end || coalesce(' default ' || t.typdefault, '')
            when 'r' then 'range of ' || (select format_type(r.rngsubtype, null) from pg_range r where r.rngtypid = t.oid)
            else 'composite (' || coalesce((select string_agg(quote_ident(a.attname) || ' ' || format_type(a.atttypid, a.atttypmod),
                                                              ', ' order by a.attnum)
                                              from pg_attribute a
                                             where a.attrelid = t.typrelid and a.attnum > 0 and not a.attisdropped), '') || ')'
          end as line
     from pg_type t join pg_namespace n on n.oid = t.typnamespace
     left join pg_class tc on tc.oid = t.typrelid
    where n.nspname = any($1) and (t.typtype in ('e', 'd', 'r') or (t.typtype = 'c' and tc.relkind = 'c'))`,
  `select n.nspname as schema, '' as relation,
          'type ' || quote_ident(t.typname) || ' constraint ' || quote_ident(k.conname) || ' '
            || pg_get_constraintdef(k.oid) as line
     from pg_constraint k
     join pg_type t on t.oid = k.contypid
     join pg_namespace n on n.oid = t.typnamespace
    where n.nspname = any($1) and k.contypid <> 0`,
];

const RELATION_DETAIL =
  /^(?:column|constraint|index|trigger|policy|definition|partition (?:by|of)|inherits|grant) /;

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** Replaces a schema's name, bare or double-quoted, with `as` wherever the catalog spells it. */
function folder(schema: string, as: string): (line: string) => string {
  const quoted = new RegExp(`"${escapeRegExp(schema.replaceAll('"', '""'))}"`, "g");
  const bare = new RegExp(`(?<![A-Za-z0-9_$])${escapeRegExp(schema)}(?![A-Za-z0-9_$])`, "g");
  return (line) => line.replace(quoted, as).replace(bare, as);
}

async function schemasOf(
  q: Queryable,
  s: SnapshotSchemas,
): Promise<{ name: string; as: string }[]> {
  if (!("prefix" in s)) {
    if (new Set(s).size !== s.length) throw new InvariantError("a schema is listed twice");
    return s.map((name) => ({ name, as: name }));
  }
  const { prefix, as } = s;
  if (prefix === "" || as === "")
    throw new InvariantError("a folded snapshot needs a prefix and a name");
  const { rows } = await q.query<{ name: string }>(
    "select nspname as name from pg_namespace where starts_with(nspname, $1) order by 1",
    [prefix],
  );
  return rows.map((r) => ({ name: r.name, as }));
}

/**
 * The schemas' catalog as text for the snapshot gate: one `# schema <name>` section per schema; under it
 * each relation as `<kind> <name>` (followed by `rls` and `force-rls` when set) and, indented, its columns,
 * constraints, indexes, triggers, policies, view definition, partition key, partition bound or parent, and
 * the privileges granted on it and its columns; then the schema's privileges, functions (with a digest of the
 * body), and enum, domain (with its constraints), range and composite types. A privilege an owner holds on
 * its own object is left out. Everything is sorted by code point, whitespace runs collapse, and `normalize` runs last on
 * each line. With `{ prefix, as }`, every schema starting with the prefix is written as `as` and their lines
 * are merged, so the text is the same for one plane or fifty, and a plane that differs adds lines. The text
 * ends with a newline.
 */
export async function catalogSnapshot(
  q: Queryable,
  o: { schemas: SnapshotSchemas; normalize?(line: string): string },
): Promise<string> {
  const schemas = await schemasOf(q, o.schemas);
  const sections = new Map<string, Map<string, Set<string>>>();
  for (const s of schemas) if (!sections.has(s.as)) sections.set(s.as, new Map());
  const fold = new Map(schemas.map((s) => [s.name, folder(s.name, s.as)]));
  const asOf = new Map(schemas.map((s) => [s.name, s.as]));
  const user = (line: string): string => (o.normalize === undefined ? line : o.normalize(line));
  for (const text of QUERIES) {
    const { rows } = await q.query<{
      schema: string;
      relation: string;
      line: string;
      body?: string;
    }>(text, [schemas.map((s) => s.name)]);
    for (const r of rows) {
      const f = fold.get(r.schema) ?? ((l: string) => l);
      const norm = (l: string): string => user(f(l.replace(/\s+/g, " ").trim()));
      const relations = sections.get(asOf.get(r.schema) ?? r.schema);
      if (relations === undefined) continue;
      const lines = relations.get(r.relation) ?? new Set<string>();
      relations.set(r.relation, lines);
      const digest =
        r.body === undefined
          ? ""
          : ` sha256:${createHash("sha256").update(norm(r.body)).digest("hex").slice(0, 12)}`;
      lines.add(norm(r.line) + digest);
    }
  }
  const out: string[] = [];
  for (const name of [...sections.keys()].toSorted(byCodePoint)) {
    if (out.length > 0) out.push("");
    out.push(`# schema ${name}`);
    const relations = sections.get(name) ?? new Map<string, Set<string>>();
    for (const relation of [...relations.keys()].filter((r) => r !== "").toSorted(byCodePoint)) {
      const lines = [...(relations.get(relation) ?? [])].toSorted(byCodePoint);
      const kind = lines.filter((l) => !RELATION_DETAIL.test(l)).join(" | ") || "relation";
      const flags = / (?:rls|force-rls)(?: force-rls)?$/.exec(kind)?.[0] ?? "";
      out.push(`${kind.slice(0, kind.length - flags.length)} ${relation}${flags}`);
      for (const l of lines) if (RELATION_DETAIL.test(l)) out.push(`  ${l}`);
    }
    out.push(...[...(relations.get("") ?? [])].toSorted(byCodePoint));
  }
  return `${out.join("\n")}\n`;
}

/**
 * Compares catalogSnapshot with the committed file through guards' compareSnapshot. KEEL_SNAPSHOT_UPDATE=1
 * rewrites the file; CI refuses any rewrite (`update_in_ci`), so a drift is never accepted by the run that
 * found it.
 */
export async function checkCatalog(
  q: Queryable,
  o: { schemas: SnapshotSchemas; file: URL; normalize?(line: string): string },
): Promise<Result<{ written: boolean }, SnapshotFailure>> {
  const actual = await catalogSnapshot(q, {
    schemas: o.schemas,
    ...(o.normalize === undefined
      ? {}
      : { normalize: (line: string) => o.normalize?.(line) ?? line }),
  });
  return compareSnapshot({ path: fileURLToPath(o.file), actual, ...snapshotFlags(process.env) });
}

/**
 * Tables (plain and partitioned, not partitions) in `schemas` without row-level security, and exemptions
 * that no longer hold. Names are `schema.table` as stored. `missing` lists unprotected tables that are not
 * exempt; `staleExemptions` lists exempt names that have row-level security now or name no such table.
 */
export async function rlsCoverage(
  q: Queryable,
  o: { schemas: readonly string[]; exempt: readonly string[] },
): Promise<{ missing: string[]; staleExemptions: string[] }> {
  const { rows } = await q.query<{ name: string; rls: boolean }>(
    `select n.nspname || '.' || c.relname as name, c.relrowsecurity as rls
       from pg_class c join pg_namespace n on n.oid = c.relnamespace
      where c.relkind in ('r', 'p') and n.nspname = any($1::text[]) and not c.relispartition`,
    [o.schemas],
  );
  const exempt = new Set(o.exempt);
  const tables = new Map(rows.map((r) => [r.name, r.rls]));
  const missing = rows
    .filter((r) => !r.rls && !exempt.has(r.name))
    .map((r) => r.name)
    .toSorted(byCodePoint);
  const staleExemptions = [...exempt]
    .filter((name) => tables.get(name) !== false)
    .toSorted(byCodePoint);
  return { missing, staleExemptions };
}
