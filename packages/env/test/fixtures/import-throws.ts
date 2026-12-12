// A module that reads the environment as it loads, the way an app may: JSON.parse of a variable that holds
// something else throws, and its message quotes the value.
import { z } from "zod";
import { defineEnv, type EnvContract, type EnvShape, envVar } from "../../src/index.ts";

const creds: unknown = JSON.parse(process.env["APP_CREDS"] ?? "{}");

export const env: EnvContract<EnvShape> = defineEnv({
  prefix: "APP_",
  vars: { K: envVar(z.string(), { description: `Key (${typeof creds}).` }) },
});
