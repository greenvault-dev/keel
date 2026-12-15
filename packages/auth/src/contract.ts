import { z } from "zod";
import { MAX_IDENTIFIER_LENGTH, type ValidSession } from "./model.ts";
import { sessionFields } from "./session-fields.ts";
export interface PasswordRequest {
  identifier: string;
  password: string;
}
export const passwordSchema: z.ZodType<PasswordRequest> = z.strictObject({
  identifier: z.string().min(1).max(MAX_IDENTIFIER_LENGTH),
  password: z.string().min(1).max(4096),
});
export const sessionSchema: z.ZodType<ValidSession<string>> = z.object({
  ...sessionFields(),
  role: z.string(),
});
export const authPaths = { login: "/login", logout: "/logout", session: "/session" } as const;
