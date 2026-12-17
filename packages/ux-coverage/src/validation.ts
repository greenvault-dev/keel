import { isPlainName, isSafeRelativePath } from "@keel-kit/base";
import {
  defineFailures,
  err,
  type FailureOf,
  type Failures,
  ok,
  type Result,
} from "@keel-kit/result";
import { z } from "zod";
import type { Action } from "./index.ts";

export const plainId: z.ZodType<string> = z
  .string()
  .refine((s) => isPlainName(s), "Expected a stable, plain ID");
export const text: z.ZodType<string> = z.string().trim().min(1);
export const path: z.ZodType<string> = z
  .string()
  .refine(isSafeRelativePath, "Expected a project-relative path");
export const link: z.ZodType<string> = z
  .url({ protocol: /^https$/, normalize: true })
  .refine((value) => !/^https:\/\/[^/]*@/i.test(value), "Credentials are not allowed");
export const distinct: (items: string[]) => boolean = (items: string[]) =>
  new Set(items).size === items.length;
export const ids: z.ZodArray<z.ZodType<string>> = z.array(plainId).refine(distinct, "Duplicate ID");
export const evidence: z.ZodType<string[]> = z.array(
  z.union([link, path.refine((s) => !s.includes(":"))]),
);
export const CoverageFailures: Failures<{
  invalid: { problems: string[] };
  io: { path: string; code: string };
  exists: { path: string };
}> = defineFailures({
  invalid: z.object({ problems: z.array(z.string()) }),
  io: z.object({ path: z.string(), code: z.string() }),
  exists: z.object({ path: z.string() }),
});
export type CoverageFailure = FailureOf<typeof CoverageFailures>;
export type Checked<T> = Result<T, CoverageFailure>;

export function invalid(...problems: string[]): Checked<never> {
  return err(CoverageFailures.make("invalid", problems.join("\n"), { problems }));
}
export function parse<T>(schema: z.ZodType<T>, raw: unknown, label: string): Checked<T> {
  const r = schema.safeParse(raw);
  return r.success
    ? ok(r.data)
    : invalid(...r.error.issues.map((i) => [label, ...i.path].join(".") + " — " + i.message));
}

export function linkProblems<T>(
  byId: Map<string, T>,
  references: (value: T) => string[],
  label: string,
): string[] {
  const problems: string[] = [];
  const done = new Set<string>();
  const visiting = new Set<string>();
  function visit(key: string): void {
    if (done.has(key)) return;
    if (visiting.has(key)) {
      problems.push("Cycle at " + key);
      return;
    }
    const a = byId.get(key);
    if (!a) return;
    visiting.add(key);
    for (const ref of references(a)) {
      if (!byId.has(ref)) problems.push(key + " has missing or cross-" + label + " link " + ref);
      else visit(ref);
    }
    visiting.delete(key);
    done.add(key);
  }

  for (const id of byId.keys()) visit(id);
  return problems;
}

/** Resolve an explicit decision to the retained review, never the latest timestamp. */
export function retainedReview(
  byId: ReadonlyMap<string, Action>,
  head: string,
): string | undefined {
  const seen = new Set<string>();
  let id = head;
  let a = byId.get(id);
  while (a?.kind === "resolve") {
    if (seen.has(id)) return undefined;
    seen.add(id);
    id = a.keep;
    a = byId.get(id);
  }
  return a?.kind === "review" ? id : undefined;
}
