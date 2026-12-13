import { isInvariantError } from "@keel-kit/result";
import { describe, expect, it } from "vitest";
import {
  checkIdentifier,
  checkUnreserved,
  errorText,
  MAX_IDENTIFIER_BYTES,
  qualifiedName,
  quoteIdentifier,
} from "../src/index.ts";
import { throwsInvariant } from "./support.ts";

const HOSTILE = [
  ["a quote that would close the identifier", 'items"; drop table users; --'],
  ["a statement separator", "items;drop"],
  ["a comment", "items--x"],
  ["a space", "my table"],
  ["upper case, which Postgres folds unless quoted", "Items"],
  ["a leading digit", "1items"],
  ["a dot", "app.items"],
  ["a dollar sign", "items$1"],
  ["a hyphen", "app-items"],
  ["a NUL byte", "items\u0000"],
  ["a line break", "items\n"],
  ["a non-ASCII letter", "itemś"],
  ["a look-alike Cyrillic letter", "іtems"],
  ["a full-width letter", "ｉtems"],
  ["a backslash", "items\\"],
  ["the empty string", ""],
  ["64 bytes, which Postgres would truncate", "a".repeat(64)],
] as const;

/** The thrown value of fn, or undefined when it returns. */
function thrown(fn: () => unknown): unknown {
  try {
    fn();
  } catch (e) {
    return e;
  }
  return undefined;
}

describe("checkIdentifier", () => {
  it.each(["items", "_items", "a", "app_items_2", "a".repeat(MAX_IDENTIFIER_BYTES)])(
    "accepts %j unchanged",
    (name) => {
      expect(checkIdentifier(name, "a table name")).toBe(name);
    },
  );

  it.each(HOSTILE)("refuses %s", (_why, name) => {
    throwsInvariant(() => checkIdentifier(name, "a table name"));
  });

  it("names what was checked and never echoes the rejected text", () => {
    const e = thrown(() => checkIdentifier('x"; drop table users; --', "a table name"));
    expect(isInvariantError(e)).toBe(true);
    const message = e instanceof Error ? e.message : "";
    expect(message).toContain("a table name");
    expect(message).not.toContain("drop table");
  });

  it("holds a name to a smaller limit when the caller appends to it", () => {
    expect(checkIdentifier("a".repeat(52), "a prefix", 52)).toBe("a".repeat(52));
    throwsInvariant(() => checkIdentifier("a".repeat(53), "a prefix", 52));
  });

  it.each([0, 64, 1.5, Number.NaN])("refuses a maxBytes of %s", (maxBytes) => {
    throwsInvariant(() => checkIdentifier("a", "a name", maxBytes));
  });
});

describe("checkUnreserved", () => {
  it.each(["pg_items", "pg_"])("refuses the reserved %j", (name) => {
    throwsInvariant(() => checkUnreserved(name, "a schema name"));
  });

  it.each(["pg", "pgitems", "app_pg_items"])("accepts %j", (name) => {
    expect(checkUnreserved(name, "a schema name")).toBe(name);
  });

  it.each(HOSTILE)("refuses %s", (_why, name) => {
    throwsInvariant(() => checkUnreserved(name, "a schema name"));
  });
});

describe("quoteIdentifier", () => {
  it("quotes a checked name", () => {
    expect(quoteIdentifier("items", "a table name")).toBe('"items"');
  });

  it.each(HOSTILE)("refuses %s instead of escaping it", (_why, name) => {
    throwsInvariant(() => quoteIdentifier(name, "a table name"));
  });
});

describe("qualifiedName", () => {
  it("splits a schema-qualified name into checked parts", () => {
    expect(qualifiedName("meta.migrations", "a ledger")).toEqual({
      schema: "meta",
      table: "migrations",
    });
  });

  it("leaves the schema out of a bare name", () => {
    expect(qualifiedName("migrations", "a ledger")).toEqual({ table: "migrations" });
  });

  it.each([
    ["three parts", "a.b.c"],
    ["an empty schema", ".b"],
    ["an empty table", "a."],
    ["a lone dot", "."],
    ["the empty string", ""],
    ["a quoted part", '"a".b'],
    ["a hostile table", 'meta.x"; drop table users; --'],
    ["a hostile schema", "Meta.items"],
  ])("refuses %s", (_why, name) => {
    throwsInvariant(() => qualifiedName(name, "a ledger"));
  });
});

describe("errorText", () => {
  it("puts a Postgres error's SQLSTATE before its message", () => {
    const e = Object.assign(new Error("permission denied for schema meta"), { code: "42501" });
    expect(errorText(e)).toBe("42501: permission denied for schema meta");
  });

  it("gives the message alone when there is no code", () => {
    expect(errorText(new Error("Connection terminated unexpectedly"))).toBe(
      "Connection terminated unexpectedly",
    );
  });

  it("describes a thrown value that is not an Error", () => {
    expect(errorText("boom")).toBe("boom");
  });
});
