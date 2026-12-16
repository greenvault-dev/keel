import { z } from "zod";
import type {
  AuthenticationResponseJSON,
  CreationOptionsJSON,
  RegistrationResponseJSON,
  RequestOptionsJSON,
} from "./index.ts";
export const passkeyPaths = {
  register: "/registration/start",
  enroll: "/registration/finish",
  login: "/login/start",
  verify: "/login/finish",
  list: "/credentials",
  revoke: "/revoke",
} as const;
const id = z.string().min(1);
const credential = z.object({
  id,
  rawId: id,
  type: z.literal("public-key"),
  clientExtensionResults: z.object({}).passthrough(),
});
export const registrationSchema: z.ZodType<{
  challengeId: string;
  response: RegistrationResponseJSON;
  label?: string;
}> = z.strictObject({
  challengeId: id,
  label: z.string().max(128).exactOptional(),
  response: credential.extend({
    response: z.object({
      clientDataJSON: id,
      attestationObject: id,
      transports: z.array(z.string()).exactOptional(),
    }),
  }),
});
export const authenticationSchema: z.ZodType<{
  challengeId: string;
  response: AuthenticationResponseJSON;
}> = z.strictObject({
  challengeId: id,
  response: credential.extend({
    response: z.object({
      clientDataJSON: id,
      authenticatorData: id,
      signature: id,
      userHandle: id,
    }),
  }),
});
export const revokeSchema: z.ZodType<{ id: string }> = z.strictObject({ id });
export const enrolledSchema: z.ZodType<{ passkeyId: string }> = z.object({ passkeyId: id });
const start = z.object({ challengeId: id, options: z.looseObject({ challenge: id }) });
export const creationSchema: z.ZodType<{ challengeId: string; options: CreationOptionsJSON }> =
  z.custom<{ challengeId: string; options: CreationOptionsJSON }>(
    (v) =>
      start
        .extend({
          options: start.shape.options.extend({
            user: z.object({ id }),
            rp: z.object({ name: id }),
            pubKeyCredParams: z.array(z.object({ alg: z.number() })),
          }),
        })
        .safeParse(v).success,
  );
export const requestSchema: z.ZodType<{ challengeId: string; options: RequestOptionsJSON }> =
  z.custom<{ challengeId: string; options: RequestOptionsJSON }>(
    (v) => start.extend({ options: start.shape.options.extend({ rpId: id }) }).safeParse(v).success,
  );
