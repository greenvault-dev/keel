// tempDir outside a test: folders made at the file's top level and in a beforeAll are removed after the
// file's last afterAll. The check below is registered before ./vitest loads, so it runs after its hooks.
import { existsSync } from "node:fs";
import { afterAll, beforeAll, expect, it } from "vitest";

const made: string[] = [];

afterAll(() => {
  expect(made).toHaveLength(2);
  for (const dir of made) expect(existsSync(dir)).toBe(false);
});

const { tempDir } = await import("../src/vitest.ts");

made.push(tempDir("keel-test-gate-top-level-"));

beforeAll(() => {
  made.push(tempDir("keel-test-gate-before-all-"));
});

it("keeps folders made outside a test while the file runs", () => {
  for (const dir of made) expect(existsSync(dir)).toBe(true);
});
