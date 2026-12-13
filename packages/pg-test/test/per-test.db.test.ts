// testDatabase in beforeEach: every test starts from the template's state, not only every file.
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { type TestDatabase, testDatabase } from "../src/index.ts";

let db: TestDatabase;

beforeEach(async () => {
  db = await testDatabase({ reset: { schemas: ["app"], reseed: true } });
});
afterEach(async () => {
  await db.close();
});

async function names(): Promise<string[]> {
  const { rows } = await db.pool().query<{ name: string }>("select name from app.item order by id");
  return rows.map((r) => r.name);
}

describe("testDatabase per test", () => {
  // The two cases run in order; the second sees the first's writes only if the reset did not run.
  it("writes a row and leaves it behind", async () => {
    await db.pool().query("insert into app.item (name) values ('left by the first test')");
    expect(await names()).toEqual(["seeded-one", "seeded-two", "left by the first test"]);
  });

  it("starts from the template again, its sequence rewound", async () => {
    expect(await names()).toEqual(["seeded-one", "seeded-two"]);
    const { rows } = await db
      .pool()
      .query("insert into app.item (name) values ('next') returning id::int");
    expect(rows[0]).toEqual({ id: 3 });
  });
});
