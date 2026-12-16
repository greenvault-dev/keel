import { readdirSync, readFileSync } from "node:fs";
import { imagePart } from "@keel-kit/chat-state";
import type { SampleRegistry } from "@keel-kit/ui-contracts/specimens";
import { uiRules } from "@keel-kit/ui-guard";
import { expect, it } from "vitest";
import { createChatUi } from "../src/index.ts";

// @ts-expect-error a registry without thread actions cannot bind chat
type Incomplete = typeof createChatUi<SampleRegistry>;
it("requires a chat registry", () => {
  const factory: Incomplete = createChatUi;
  expect(factory).toBe(createChatUi);
});
it("uses the strict application profile", () => {
  const dir = new URL("../src/", import.meta.url);
  for (const path of readdirSync(dir)) {
    const text = readFileSync(new URL(path, dir), "utf8");
    for (const rule of uiRules("app", { renderer: "ui-web" }))
      expect(rule.scan({ path, text }), path + rule.id).toEqual([]);
  }
});
it("encodes only supported nonempty images", () => {
  expect(imagePart("image/png", new Uint8Array([251, 255]))?.data).toBe("+/8=");
  expect(imagePart("image/svg+xml", new Uint8Array([1]))).toBeUndefined();
  expect(imagePart("image/png", new Uint8Array())).toBeUndefined();
});
