import { fileURLToPath } from "node:url";
import { harnessThemes } from "@keel-kit/theme/fixtures";
import { LAYER_ORDER } from "@keel-kit/theme/web";
import { build } from "vite";
import { expect, it } from "vitest";
import { themePlugin } from "../src/vite.ts";

it("boots the cascade before entry and lazy stylesheets", async () => {
  const built = await build({
    configFile: false,
    root: fileURLToPath(new URL("./fixtures/lazy", import.meta.url)),
    logLevel: "silent",
    plugins: [themePlugin({ themes: harnessThemes })],
    build: { write: false, cssCodeSplit: true },
  });
  if (!("output" in built)) throw new Error("Expected one build");
  const html = built.output.find((x) => x.fileName === "index.html");
  if (html?.type !== "asset") throw new Error("Missing HTML");
  const source = String(html.source);
  expect(built.output.filter((x) => x.fileName.endsWith(".css"))).toHaveLength(2);
  expect(source.indexOf(LAYER_ORDER)).toBeGreaterThan(0);
  expect(source.indexOf(LAYER_ORDER)).toBeLessThan(source.indexOf("<link"));
  expect(source.indexOf(LAYER_ORDER)).toBeLessThan(source.indexOf("<script"));
  expect(source).toContain("root.theme");
});
