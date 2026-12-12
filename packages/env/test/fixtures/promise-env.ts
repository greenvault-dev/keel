// A contract whose schemas misbehave on any value: a transform and a refinement that return a promise from a
// plain function, which only running them reveals, and a preprocess that throws. Each quotes its input in
// what it throws or rejects with, so a test can look for the value. The bin tests load this module by path.
import { z } from "zod";
import { defineEnv, type EnvContract, type EnvShape, envVar } from "../../src/index.ts";

export const promiseEnv: EnvContract<EnvShape> = defineEnv({
  prefix: "P_",
  vars: {
    CREDS: envVar(
      z.string().transform((s) => Promise.resolve().then((): unknown => JSON.parse(s))),
      { description: "Credentials JSON.", secret: true },
    ),
    TOKEN: envVar(
      z.string().refine((s) => Promise.reject(new Error(`refused ${s}`))),
      { description: "Token.", secret: true },
    ),
    TRIMMED: envVar(
      z.preprocess((v) => {
        throw new Error(`cannot trim ${String(v)}`);
      }, z.string()),
      { description: "A trimmed secret.", secret: true },
    ),
  },
});
