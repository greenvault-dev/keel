import { ok } from "@keel-kit/result";
import type { Library, TaskIndex } from "../tasks.ts";

export function memoryTaskIndex(seed: Library): TaskIndex {
  const library = structuredClone(seed);
  return {
    async list() {
      return ok(structuredClone(library));
    },
  };
}
