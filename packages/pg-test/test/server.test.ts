// Role and database URLs as pg reads them: whatever form the admin URL takes, a clone URL names the clone and
// a role URL connects as the role, never as the admin.

import { Client } from "pg";
import { describe, expect, it } from "vitest";
import { databaseUrl, urlWithUser } from "../src/server.ts";

function parsed(url: string): Record<string, unknown> {
  const c = new Client({ connectionString: url });
  return { user: c.user, password: c.password, database: c.database, host: c.host };
}

describe("databaseUrl and urlWithUser", () => {
  it.each([
    ["userinfo over TCP", "postgres://postgres:secret@127.0.0.1:5432/postgres", "127.0.0.1"],
    [
      "?user= in the query",
      "postgresql://postgres:secret@localhost/postgres?user=postgres",
      "localhost",
    ],
    [
      "?password= in the query",
      "postgresql://postgres@localhost/postgres?password=admin",
      "localhost",
    ],
    [
      "?database= in the query",
      "postgres://postgres:secret@127.0.0.1/postgres?database=other",
      "127.0.0.1",
    ],
    ["a socket in ?host=", "postgres:///postgres?host=/tmp&user=postgres", "/tmp"],
    ["an encoded socket host", "postgres://postgres@%2Ftmp%2Fpg/postgres", "/tmp/pg"],
    ["a socket: URL", "socket:/tmp?db=postgres&user=postgres", "/tmp"],
  ])("connects as the role to the clone, with %s", (_, admin, host) => {
    expect(parsed(urlWithUser(databaseUrl(admin, "keel_c_x"), "app_rw", "derived"))).toEqual({
      user: "app_rw",
      password: "derived",
      database: "keel_c_x",
      host,
    });
  });

  it("keeps the admin's credentials on a clone URL", () => {
    expect(
      parsed(databaseUrl("postgres://postgres:secret@127.0.0.1/postgres", "keel_c_x")),
    ).toEqual({
      user: "postgres",
      password: "secret",
      database: "keel_c_x",
      host: "127.0.0.1",
    });
  });

  it("refuses an admin URL that is not a URL", () => {
    expect(() => databaseUrl("host=/tmp dbname=postgres", "x")).toThrow(/not a URL/);
  });
});
