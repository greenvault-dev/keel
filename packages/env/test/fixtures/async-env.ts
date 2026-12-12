// A contract with an async transform, which envVar refuses as the module loads.
import { z } from "zod";
import { defineEnv, type EnvContract, type EnvShape, envVar } from "../../src/index.ts";

export const asyncEnv: EnvContract<EnvShape> = defineEnv({
  prefix: "P_",
  vars: {
    CREDS: envVar(
      z.string().transform(async (s): Promise<unknown> => JSON.parse(s)),
      { description: "Credentials JSON.", secret: true },
    ),
  },
});
