import { describe, expect, it } from "vitest";
import { currentSetting, type Queryable, settingsStatement } from "../src/index.ts";
import { rowsOf, throwsInvariant } from "./support.ts";

describe("settingsStatement", () => {
  it("sets every entry transaction-locally in one statement, values bound", () => {
    expect(settingsStatement({ "app.account_id": "a1", "app.user_id": "u'1" })).toEqual({
      text: "select set_config($1, $2, true), set_config($3, $4, true)",
      values: ["app.account_id", "a1", "app.user_id", "u'1"],
    });
  });

  it("treats an empty value as a bug", () => {
    throwsInvariant(() => settingsStatement({ "app.account_id": "" }));
  });

  it("treats an empty map as a bug", () => {
    throwsInvariant(() => settingsStatement({}));
  });

  it("refuses a built-in setting such as role", () => {
    throwsInvariant(() => settingsStatement({ role: "postgres" }));
    throwsInvariant(() => settingsStatement({ "app.x; drop": "1" }));
  });
});

const answering = (value: string | null): Queryable => ({
  // oxlint-disable-next-line typescript/no-unnecessary-type-parameters -- Queryable's signature
  async query<R>(_text: string, params?: unknown[]) {
    expect(params).toEqual(["app.account_id"]);
    return { rows: rowsOf<R>([{ value }]), rowCount: 1 };
  },
});

describe("currentSetting", () => {
  it("reads a value and maps unset and empty to undefined", async () => {
    expect(await currentSetting(answering("a1"), "app.account_id")).toBe("a1");
    expect(await currentSetting(answering(null), "app.account_id")).toBeUndefined();
    expect(await currentSetting(answering(""), "app.account_id")).toBeUndefined();
  });
});
