import { z } from "zod";
import { AUTH_METHODS, CARRIERS, type ValidSession } from "./model.ts";
/** Shared by the HTTP session view and the stored grant. Roles are resolved at read time. */
export function sessionFields(): {
  [K in keyof Omit<ValidSession<string>, "role">]: z.ZodType<ValidSession<string>[K]>;
} {
  return {
    accountId: z.string(),
    sessionId: z.string(),
    method: z.enum(AUTH_METHODS),
    carrier: z.enum(CARRIERS),
    audience: z.string().nullable(),
    parentSessionId: z.string().nullable(),
  };
}
