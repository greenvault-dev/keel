// A sample app contract: plain and secret variables, a switched group, and a mail fragment with an
// envOneOf, merged in under its own prefix. The bin tests load this module by path. Exported contracts
// carry their shape type, as isolatedDeclarations asks of a library that exports a fragment.
import { z } from "zod";
import {
  defineEnv,
  type EnvContract,
  envGroup,
  envOneOf,
  envVar,
  type OneOf,
  type VarGroup,
  type VarSpec,
} from "../../src/index.ts";

/** A variable that is always set once loaded, and one that is a secret. */
type Plain<T> = VarSpec<T, false, false>;
type SecretVar<T> = VarSpec<T, true, false>;

// Shapes are type aliases: an object type alias satisfies EnvShape's index signature, an interface does not.
export type MailShape = {
  readonly MAIL_FROM: Plain<string>;
  readonly mail: OneOf<
    {
      outbox: VarGroup<{ OUTBOX_FILE: Plain<string> }>;
      smtp: VarGroup<{
        SMTP_HOST: Plain<string>;
        SMTP_PORT: Plain<number>;
        SMTP_PASSWORD: SecretVar<string>;
      }>;
    },
    true
  >;
};

/** A prefix-taking fragment, the way a package that reads env exports one. */
export function mailEnv(prefix: string): EnvContract<MailShape> {
  return defineEnv({
    prefix,
    vars: {
      MAIL_FROM: envVar(z.email(), { description: "Sender address.", example: "app@example.test" }),
      mail: envOneOf({
        name: "mail transport",
        required: true,
        groups: {
          outbox: envGroup({
            group: "outbox",
            vars: {
              OUTBOX_FILE: envVar(z.string().min(1), {
                description: "File that collects outgoing mail.",
              }),
            },
          }),
          smtp: envGroup({
            group: "smtp",
            vars: {
              SMTP_HOST: envVar(z.string().min(1), { description: "SMTP server host." }),
              SMTP_PORT: envVar(z.coerce.number().int(), {
                description: "SMTP server port.",
                default: 465,
              }),
              SMTP_PASSWORD: envVar(z.string().min(1), {
                description: "SMTP password.",
                secret: true,
              }),
            },
          }),
        },
      }),
    },
  });
}

export type BaseShape = {
  readonly PORT: Plain<number>;
  readonly ORIGIN: VarSpec<string, false, true>;
  readonly DATABASE_URL: SecretVar<string>;
  readonly SESSION_KEY: VarSpec<string, true, true>;
  readonly push: VarGroup<{
    VAPID_PUBLIC_KEY: Plain<string>;
    VAPID_PRIVATE_KEY: SecretVar<string>;
  }>;
};

export const baseEnv: EnvContract<BaseShape> = defineEnv({
  prefix: "APP_",
  modeVar: "NODE_ENV",
  vars: {
    PORT: envVar(z.coerce.number().int().min(1).max(65535), {
      description: "Port the server listens on.",
      default: 3000,
    }),
    ORIGIN: envVar(z.url(), {
      description: "Public origin of the app.",
      example: "https://app.example.test",
      requiredIn: ["production"],
    }),
    DATABASE_URL: envVar(z.string().min(1), {
      description: "Database connection URL.",
      secret: true,
    }),
    SESSION_KEY: envVar(z.string().min(32), {
      description: "Key that signs sessions.",
      secret: true,
      requiredIn: ["production"],
    }),
    push: envGroup({
      group: "push",
      switch: "PUSH",
      vars: {
        VAPID_PUBLIC_KEY: envVar(z.string().min(1), { description: "Web Push public key." }),
        VAPID_PRIVATE_KEY: envVar(z.string().min(1), {
          description: "Web Push private key.",
          secret: true,
        }),
      },
    }),
  },
});

export const appEnv: EnvContract<BaseShape & MailShape> = baseEnv.merge(mailEnv("APP_MAIL_"));

/** A value for every non-secret variable of the contracts above, as the conformance kit asks. */
export const validEnv: {
  readonly base: Readonly<Record<string, string>>;
  mail(prefix: string): Readonly<Record<string, string>>;
} = {
  base: { APP_ORIGIN: "https://app.example.test", APP_VAPID_PUBLIC_KEY: "public-key" },
  mail: (prefix) => ({
    [`${prefix}MAIL_FROM`]: "app@example.test",
    [`${prefix}OUTBOX_FILE`]: "outbox.jsonl",
    [`${prefix}SMTP_HOST`]: "smtp.example.test",
  }),
};
