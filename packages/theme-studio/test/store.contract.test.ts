import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { vitestApi } from "@keel-kit/contract-kit/vitest";
import { defineTheme } from "@keel-kit/theme";
import { describeThemeConformance } from "@keel-kit/theme/testing";
import { uiRules } from "@keel-kit/ui-guard";
import { describe, expect, it } from "vitest";
import { fileStore, scaffoldTheme } from "../src/node.ts";
import { memoryThemeStore } from "../src/testing/theme-store.ts";
import { describeThemeStoreConformance } from "../src/testing.ts";

const folder = () => mkdtemp(join(tmpdir(), "themes-"));
describe("memory", () => describeThemeStoreConformance(memoryThemeStore, vitestApi));
describe("files", () =>
  describeThemeStoreConformance(async () => fileStore(await folder()), vitestApi));
describeThemeConformance(
  () => ({ themes: (["rounded", "ledger"] as const).map((p) => defineTheme(scaffoldTheme(p, p))) }),
  vitestApi,
);
it("allows repair of low-contrast files but refuses saving them", async () => {
  const dir = await folder(),
    doc = scaffoldTheme("draft", "rounded");
  const bad = {
    ...doc,
    tokens: {
      ...doc.tokens,
      color: { ...doc.tokens.color, pin: { light: { fg: "#ffffff" as const } } },
    },
  };
  await writeFile(join(dir, "draft.json"), JSON.stringify(bad));
  for (const store of [fileStore(dir), memoryThemeStore([bad])]) {
    expect((await store.load("draft"))?.doc).toEqual(bad);
    expect((await store.save(bad)).ok).toBe(false);
  }
});
it("uses the strict application profile", async () => {
  for (const path of ["index.tsx", "host.tsx", "trip.tsx", "workspace.tsx", "project.ts"]) {
    const text = await readFile(new URL("../src/" + path, import.meta.url), "utf8");
    for (const rule of uiRules("app", { renderer: "ui-web" }))
      expect(rule.scan({ path, text }), rule.id).toEqual([]);
  }
});
it("identifies a file revision consistently after saving and archiving", async () => {
  const store = fileStore(await folder());
  const first = scaffoldTheme("draft", "rounded");
  const saved = await store.save(first);
  if (!saved.ok) throw Error(saved.error.message);
  expect(await store.load(first.id)).toEqual(saved.value);
  const next = await store.save({ ...first, label: "New label" });
  if (!next.ok) throw Error(next.error.message);
  expect(await store.history?.(first.id)).toEqual([next.value, saved.value]);
});
