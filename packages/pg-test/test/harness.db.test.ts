// The harness on a real server: the clone, its roles, the per-file reset by prefix and by list.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { type TestDatabase, testDatabase } from "../src/index.ts";
import { APP_ROLE } from "./global-setup.ts";
import { withDb } from "./support.ts";

let db: TestDatabase;

beforeAll(async () => {
  db = await testDatabase({ reset: { schemas: { prefix: "plane_" }, reseed: true } });
});
afterAll(async () => {
  await db.close();
});

interface State {
  items: { id: number; name: string }[];
  notes: unknown[];
  noteCount: unknown;
  planes: string[];
  ticket: unknown;
}

async function snapshotState(url: string): Promise<State> {
  return withDb(url, async (c) => {
    const items = await c.query<{ id: number; name: string }>(
      "select id::int, name from app.item order by id",
    );
    const notes = await c.query("select id, body from plane_seed.note order by id");
    const planes = await c.query<{ nspname: string }>(
      "select nspname from pg_namespace where nspname like 'plane\\_%' order by 1",
    );
    const ticket = await c.query("select last_value::int from app.ticket");
    const noteCount = await c.query("select n from plane_seed.note_count");
    return {
      items: items.rows,
      notes: notes.rows,
      noteCount: noteCount.rows[0],
      planes: planes.rows.map((r) => r.nspname),
      ticket: ticket.rows[0],
    };
  });
}

describe("testDatabase", () => {
  it("hands out a clone of the migrated template with its seed rows", async () => {
    const pool = db.pool();
    const { rows } = await pool.query("select name from app.item order by id");
    expect(rows.map((r: { name: string }) => r.name)).toEqual(["seeded-one", "seeded-two"]);
    expect(new URL(db.url).pathname).toMatch(/^\/keel_pgtest_c_[0-9a-z]+_[0-9a-z]{6}_w\d+$/);
  });

  it("connects as a login role the options list, with the grants applied in the template", async () => {
    const pool = db.pool({ role: APP_ROLE, max: 2 });
    const { rows } = await pool.query(
      "select current_user as u, count(*)::int as n from app.setting",
    );
    expect(rows[0]).toEqual({ u: APP_ROLE, n: 1 });
    // RLS on app.item: no scope set, so the runtime role sees nothing.
    const items = await pool.query("select count(*)::int as n from app.item");
    expect(items.rows[0]).toEqual({ n: 0 });
    expect(() => db.urlAs("someone_else")).toThrow(/login role/);
  });

  it("slot reuse resets plane schemas by prefix and reseeds", async () => {
    const before = await snapshotState(db.url);
    await withDb(db.url, async (c) => {
      await c.query("insert into app.item (name) values ('written by a test')");
      await c.query("delete from plane_seed.note");
      await c.query("insert into plane_seed.note (body) values ('a test note'), ('another')");
      await c.query("refresh materialized view plane_seed.note_count");
      await c.query("select nextval('app.ticket'), nextval('app.ticket')");
      await c.query("create schema plane_made_by_test");
      await c.query("create table plane_made_by_test.t (id int)");
      await c.query("create schema other_kept");
    });
    // A second call in this slot finds the clone and resets it, as the next file would.
    const again = await testDatabase({ reset: { schemas: { prefix: "plane_" }, reseed: true } });
    const after = await snapshotState(again.url);
    expect(again.url).toBe(db.url);
    // app is outside the prefix: its extra row stays; the plane is back to its template state, its
    // materialized view refreshed over the seed rows.
    expect(before.noteCount).toEqual({ n: 1 });
    expect(after).toEqual({
      ...before,
      items: [...before.items, { id: 3, name: "written by a test" }],
      ticket: { last_value: 3 },
    });
    const kept = await withDb(db.url, (c) =>
      c.query("select 1 from pg_namespace where nspname = 'other_kept'"),
    );
    expect(kept.rowCount).toBe(1);
    // The plane's serial continues from its template position.
    await withDb(db.url, async (c) => {
      const { rows } = await c.query(
        "insert into plane_seed.note (body) values ('next') returning id",
      );
      expect(rows[0]).toEqual({ id: 2 });
    });
    await again.close();
  });

  it("a listed reset touches only the listed schemas and reseeds them", async () => {
    await withDb(db.url, async (c) => {
      await c.query("insert into app.item (name) values ('another')");
      await c.query("insert into plane_seed.note (body) values ('kept by a listed reset')");
    });
    const reset = await testDatabase({ reset: { schemas: ["app"], reseed: true } });
    const state = await snapshotState(reset.url);
    expect(state).toMatchObject({
      items: [
        { id: 1, name: "seeded-one" },
        { id: 2, name: "seeded-two" },
      ],
      ticket: { last_value: 1 },
    });
    expect(state.notes).toContainEqual(expect.objectContaining({ body: "kept by a listed reset" }));
    await reset.close();
  });

  it("a listed reset without reseed leaves the listed schemas empty", async () => {
    const empty = await testDatabase({ reset: { schemas: ["app"], reseed: false } });
    await withDb(empty.url, async (c) => {
      const { rows } = await c.query("select count(*)::int as n from app.setting");
      expect(rows[0]).toEqual({ n: 0 });
      const id = await c.query("insert into app.item (name) values ('first') returning id::int");
      expect(id.rows[0]).toEqual({ id: 1 });
    });
    // Back to the template for the rest of the file.
    const back = await testDatabase({ reset: { schemas: ["app"], reseed: true } });
    await Promise.all([empty.close(), back.close()]);
  });

  it("resets a table outside the targets that the truncate reaches through a foreign key", async () => {
    await withDb(db.url, async (c) => {
      await c.query("insert into audit.log (item_id, note) values (2, 'written by a test')");
    });
    const reset = await testDatabase({ reset: { schemas: ["app"], reseed: true } });
    await withDb(reset.url, async (c) => {
      const { rows } = await c.query("select id, item_id::int, note from audit.log order by id");
      expect(rows).toEqual([{ id: 1, item_id: 1, note: "seeded log" }]);
      const next = await c.query(
        "insert into audit.log (item_id, note) values (1, 'next') returning id",
      );
      expect(next.rows[0]).toEqual({ id: 2 });
    });
    await reset.close();
  });

  it("puts each row of an inheritance tree back into its own table", async () => {
    const reset = await testDatabase({ reset: { schemas: ["audit"], reseed: true } });
    await withDb(reset.url, async (c) => {
      const own = await c.query("select id, label from only audit.parent order by id");
      expect(own.rows).toEqual([{ id: 1, label: "parent row" }]);
      const all = await c.query("select id from audit.parent order by id");
      expect(all.rows).toEqual([{ id: 1 }, { id: 2 }]);
    });
    await reset.close();
  });
});
