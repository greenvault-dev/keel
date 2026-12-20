import { stableStringify } from "@keel-kit/base";
import { ok } from "@keel-kit/result";
import type { ResumeState, ResumeStore } from "../resume.ts";

/** Supply one instance per principal. */
export function memoryResumeStore(): ResumeStore {
  const views = new Map<string | undefined, ResumeState>();
  return {
    async load(key) {
      return ok(structuredClone(views.get(stableStringify(key)) ?? null));
    },
    async save(key, state) {
      views.set(stableStringify(key), structuredClone(state));
      return ok();
    },
  };
}
