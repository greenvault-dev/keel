import { describe, expect, it } from "vitest";
import { z } from "zod";
import { defineEnv, envVar, secretManifestSchema } from "../src/index.ts";
import { appEnv } from "./fixtures/app-env.ts";

// Golden files: a change to either text is a change for every app that commits a generated file.
const EXAMPLE = `# Generated from the environment contract. Change the contract, then regenerate this file.

# The runtime mode: development, test, production. Unset means production.
NODE_ENV=

# Port the server listens on.
# default 3000
APP_PORT=3000

# Public origin of the app.
# required in production
APP_ORIGIN=https://app.example.test

# Database connection URL.
# secret; or put it in a file and set APP_DATABASE_URL_FILE to its path; required
APP_DATABASE_URL=

# Key that signs sessions.
# secret; or put it in a file and set APP_SESSION_KEY_FILE to its path; required in production
APP_SESSION_KEY=

# push: off unless APP_PUSH=on; then set all of these.
# APP_PUSH=on

# Web Push public key.
# required
# APP_VAPID_PUBLIC_KEY=

# Web Push private key.
# secret; or put it in a file and set APP_VAPID_PRIVATE_KEY_FILE to its path; required
# APP_VAPID_PRIVATE_KEY=

# Sender address.
# required
APP_MAIL_MAIL_FROM=app@example.test

# mail transport: exactly one of outbox, smtp.

# outbox: set all of these or none.

# File that collects outgoing mail.
# required
# APP_MAIL_OUTBOX_FILE=

# smtp: set all of these or none.

# SMTP server host.
# required
# APP_MAIL_SMTP_HOST=

# SMTP server port.
# default 465
# APP_MAIL_SMTP_PORT=465

# SMTP password.
# secret; or put it in a file and set APP_MAIL_SMTP_PASSWORD_FILE to its path; required
# APP_MAIL_SMTP_PASSWORD=
`;

const MANIFEST = {
  version: 1,
  entries: [
    {
      name: "APP_DATABASE_URL",
      fileVar: "APP_DATABASE_URL_FILE",
      description: "Database connection URL.",
      requiredIn: ["development", "test", "production"],
    },
    {
      name: "APP_SESSION_KEY",
      fileVar: "APP_SESSION_KEY_FILE",
      description: "Key that signs sessions.",
      requiredIn: ["production"],
    },
    {
      name: "APP_VAPID_PRIVATE_KEY",
      fileVar: "APP_VAPID_PRIVATE_KEY_FILE",
      description: "Web Push private key.",
      requiredIn: [],
    },
    {
      name: "APP_MAIL_SMTP_PASSWORD",
      fileVar: "APP_MAIL_SMTP_PASSWORD_FILE",
      description: "SMTP password.",
      requiredIn: [],
    },
  ],
};

describe("example()", () => {
  it("matches the golden text", () => {
    expect(appEnv.example()).toBe(EXAMPLE);
  });

  it("never shows a secret's example, and quotes a value an env file would split", () => {
    const c = defineEnv({
      prefix: "",
      vars: {
        TOKEN: envVar(z.string(), {
          description: "Token.",
          secret: true,
          example: "tok-live-0123456789abcdef",
        }),
        GREETING: envVar(z.string(), { description: "Two\nlines.", default: "hello world" }),
        LIST: envVar(z.array(z.string()).or(z.string()), {
          description: "List.",
          default: ["a", "b"],
        }),
      },
    });
    expect(c.example()).not.toContain("tok-live");
    expect(c.example()).toContain('# Two\n# lines.\n# default hello world\nGREETING="hello world"');
    expect(c.example()).toContain('LIST="[\\"a\\",\\"b\\"]"');
  });
});

describe("manifest()", () => {
  it("matches the golden manifest and parses under secretManifestSchema", () => {
    expect(appEnv.manifest()).toEqual(MANIFEST);
    expect(secretManifestSchema.parse(JSON.parse(JSON.stringify(appEnv.manifest())))).toEqual(
      MANIFEST,
    );
  });

  it("is refused by the schema with an unknown field or version", () => {
    expect(secretManifestSchema.safeParse({ ...MANIFEST, version: 2 }).success).toBe(false);
    expect(secretManifestSchema.safeParse({ ...MANIFEST, extra: true }).success).toBe(false);
  });
});
