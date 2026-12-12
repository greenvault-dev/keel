// Contracts that try the guard, each with a secret and a plain variable whose app code
// quotes the value in a place the guard has to cover: an error function that throws, one that returns
// a rejecting promise, a transform that returns another realm's promise, and an issue code set to the
// value. `file` needs only a secret, for a _FILE variable set to the secret itself. The tests load these
// by path and by name.
import { runInNewContext } from "node:vm";
import { z } from "zod";
import { defineEnv, type EnvContract, type EnvShape, envVar } from "../../src/index.ts";

export const GUARD_CANARY = "guard-canary-9Kd3";

const throwing = (i: { input?: unknown }): never => {
  throw new Error(`bad ${String(i.input)}`);
};
const rejecting = (i: { input?: unknown }): string =>
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- an error function that lies is the attack
  Promise.reject(new Error(`bad ${String(i.input)}`)) as unknown as string;
const Foreign: PromiseConstructor = runInNewContext("Promise");

/** A contract over H_KEY (a secret) and H_NAME, both with `schema`. */
const both = (schema: () => z.ZodType): EnvContract<EnvShape> =>
  defineEnv({
    prefix: "H_",
    vars: {
      KEY: envVar(schema(), { description: "Key.", secret: true }),
      NAME: envVar(schema(), { description: "Name." }),
    },
  });

export const fileEnv: EnvContract<EnvShape> = defineEnv({
  prefix: "H_",
  vars: { KEY: envVar(z.string(), { description: "Key.", secret: true }) },
});
export const throwingErrorEnv: EnvContract<EnvShape> = both(() =>
  z.string().min(99, { error: throwing }),
);
export const rejectingErrorEnv: EnvContract<EnvShape> = both(() =>
  z.string().min(99, { error: rejecting }),
);
export const foreignPromiseEnv: EnvContract<EnvShape> = both(() =>
  z.string().transform((s) => Foreign.reject(new Error(`bad ${s}`))),
);
export const castCodeEnv: EnvContract<EnvShape> = both(() =>
  z.string().superRefine((s, ctx) => {
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the cast is the attack
    ctx.addIssue({ code: s as "custom", message: "x" });
  }),
);
/** A transform and a refinement that return a rejecting promise, for a run with frozen intrinsics. */
export const promiseEnv: EnvContract<EnvShape> = defineEnv({
  prefix: "H_",
  vars: {
    KEY: envVar(
      z.string().transform((s) => Promise.reject(new Error(`bad ${s}`))),
      { description: "Key.", secret: true },
    ),
    NAME: envVar(
      z.string().refine((s) => Promise.reject(new Error(`bad ${s}`))),
      { description: "Name." },
    ),
  },
});

export const GUARD_ENVS: Readonly<Record<string, EnvContract<EnvShape>>> = {
  fileEnv,
  throwingErrorEnv,
  rejectingErrorEnv,
  foreignPromiseEnv,
  castCodeEnv,
  promiseEnv,
};

/** A contract-shaped object whose example() throws with the value, as a contract from app code may. */
export const throwingContract: EnvContract<EnvShape> = {
  prefix: "H_",
  load: (source) => fileEnv.load(source),
  example: () => {
    throw new Error(`bad ${process.env["H_KEY"] ?? ""}`);
  },
  manifest: () => fileEnv.manifest(),
  merge: (other) => fileEnv.merge(other),
  vars: () => fileEnv.vars(),
};
