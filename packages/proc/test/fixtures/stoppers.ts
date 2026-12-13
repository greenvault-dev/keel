// The supervisor module of the tests: a resource type "thing" whose resources are marker files in
// THING_DIR (`<id>.running` while it runs; stop removes it and writes `<id>.stopped`), and an echo handler.
import { existsSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Json } from "@keel-kit/base";
import { createStopperRegistry, type StopperRegistry } from "../../src/index.ts";

const dir = process.env["THING_DIR"] ?? "";

export function stoppers(): StopperRegistry<string> {
  const reg = createStopperRegistry<string>(["thing"]);
  reg.register("thing", {
    stop(id) {
      rmSync(join(dir, `${id}.running`), { force: true });
      writeFileSync(join(dir, `${id}.stopped`), "");
      return Promise.resolve();
    },
    isGone: (id) => Promise.resolve(!existsSync(join(dir, `${id}.running`))),
  });
  return reg;
}

export const handlers: Record<string, (args: Json | undefined) => Json> = {
  echo: (args) => args ?? null,
};
