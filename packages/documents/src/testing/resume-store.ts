import { ok } from "@keel-kit/result";
import { type ResumeState, type ResumeStore, resumeKey } from "../resume.ts";

/** Supply one instance per principal. */
export function memoryResumeStore(): ResumeStore {
  const views = new Map<string, ResumeState>();
  return {
    async load(key) {
      return ok(structuredClone(views.get(resumeKey(key)) ?? null));
    },
    async save(key, state) {
      views.set(resumeKey(key), structuredClone(state));
      return ok();
    },
  };
}
