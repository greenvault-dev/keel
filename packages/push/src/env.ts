// The env fragment an app merges into its own contract, and the step from loaded values to the VAPID
// settings ./server's resolveVapid takes.

import { decodeBase64url } from "@keel-kit/base";
import {
  defineEnv,
  type EnvContract,
  type EnvFailure,
  EnvFailures,
  EnvProblems,
  envGroup,
  envVar,
  type InferEnv,
  type Secret,
  type VarGroup,
  type VarSpec,
} from "@keel-kit/env";
import { err, ok, type Result } from "@keel-kit/result";
import { z } from "zod";

const VAPID_PUBLIC_BYTES = 65;
const VAPID_PRIVATE_BYTES = 32;

/** An uncompressed P-256 public key, base64url without padding (65 bytes). */
export function isVapidPublicKey(text: string): boolean {
  if (!/^[A-Za-z0-9_-]+$/.test(text)) return false;
  const b = decodeBase64url(text);
  return b?.length === VAPID_PUBLIC_BYTES && b[0] === 4;
}

/** A P-256 private key, base64url without padding (32 bytes). */
export function isVapidPrivateKey(text: string): boolean {
  if (!/^[A-Za-z0-9_-]+$/.test(text)) return false;
  return decodeBase64url(text)?.length === VAPID_PRIVATE_BYTES;
}

/** A VAPID subject: a mailto: address or an https: URL. */
export function isVapidSubject(text: string): boolean {
  try {
    const u = new URL(text);
    return (u.protocol === "mailto:" && u.pathname.includes("@")) || u.protocol === "https:";
  } catch {
    return false;
  }
}

/** What resolveVapid needs from configuration. */
export interface VapidSettings {
  /** The contact the push services may reach: mailto: or https:. */
  subject: string;
  /** Where a generated key pair persists across restarts. */
  keyFile?: string;
  /** A configured key pair, which wins over the file. */
  configured?: { publicKey: string; privateKey: Secret };
}

export type PushEnvShape = {
  readonly push: VarGroup<{
    readonly VAPID_SUBJECT: VarSpec<string, false, false>;
    readonly VAPID_KEY_FILE: VarSpec<string | undefined, false, false>;
  }>;
  readonly vapidKeys: VarGroup<{
    readonly VAPID_PUBLIC_KEY: VarSpec<string, false, false>;
    readonly VAPID_PRIVATE_KEY: VarSpec<string, true, false>;
  }>;
};

/**
 * The push variables under `prefix`, in two all-or-none groups: `push` (VAPID_SUBJECT, with an optional
 * VAPID_KEY_FILE) and `vapidKeys` (VAPID_PUBLIC_KEY and the secret VAPID_PRIVATE_KEY). A half-set key pair,
 * a malformed key or subject, or a key file without a subject is a load problem; nothing set leaves push
 * off. Pass the loaded values to vapidSettings, which reports the rules that span both groups.
 */
export function pushEnv(prefix: string): EnvContract<PushEnvShape> {
  return defineEnv({
    prefix,
    vars: {
      push: envGroup({
        group: "push",
        vars: {
          VAPID_SUBJECT: envVar(z.string().refine(isVapidSubject, "a mailto: or https: URL"), {
            description: "Contact for the push services, a mailto: address or an https: URL.",
            example: "mailto:push@example.com",
          }),
          VAPID_KEY_FILE: envVar(z.string().min(1).optional(), {
            description:
              "File that keeps a generated VAPID key pair across restarts (written 0600).",
            example: "/data/vapid.json",
          }),
        },
      }),
      vapidKeys: envGroup({
        group: "vapid keys",
        vars: {
          VAPID_PUBLIC_KEY: envVar(z.string().refine(isVapidPublicKey, "65 bytes, base64url"), {
            description: "VAPID public key, base64url (65 bytes).",
          }),
          VAPID_PRIVATE_KEY: envVar(z.string().refine(isVapidPrivateKey, "32 bytes, base64url"), {
            description: "VAPID private key, base64url (32 bytes).",
            secret: true,
          }),
        },
      }),
    },
  });
}

/** The loaded values of pushEnv. */
export type PushEnvValues = InferEnv<PushEnvShape>;

/**
 * The settings for resolveVapid, or undefined when nothing is set (push is off). The two rules env cannot
 * express across groups fail as an env load does (`env_invalid`, with the full variable names under
 * `prefix`): a key pair without VAPID_SUBJECT (`missing` VAPID_SUBJECT), and VAPID_SUBJECT with neither a
 * key pair nor VAPID_KEY_FILE (`missing` VAPID_KEY_FILE). A partial configuration never turns push off.
 */
export function vapidSettings(
  values: PushEnvValues,
  prefix: string,
): Result<VapidSettings | undefined, EnvFailure> {
  const { push, vapidKeys } = values;
  if (push === undefined) {
    if (vapidKeys === undefined) return ok(undefined);
    return problem(
      `${prefix}VAPID_SUBJECT`,
      `${prefix}VAPID_PUBLIC_KEY and ${prefix}VAPID_PRIVATE_KEY are set but ${prefix}VAPID_SUBJECT is not`,
    );
  }
  if (vapidKeys === undefined && push.VAPID_KEY_FILE === undefined)
    return problem(
      `${prefix}VAPID_KEY_FILE`,
      `${prefix}VAPID_SUBJECT is set but neither ${prefix}VAPID_KEY_FILE nor ${prefix}VAPID_PUBLIC_KEY and ${prefix}VAPID_PRIVATE_KEY are`,
    );
  const out: VapidSettings = { subject: push.VAPID_SUBJECT };
  if (push.VAPID_KEY_FILE !== undefined) out.keyFile = push.VAPID_KEY_FILE;
  if (vapidKeys !== undefined)
    out.configured = {
      publicKey: vapidKeys.VAPID_PUBLIC_KEY,
      privateKey: vapidKeys.VAPID_PRIVATE_KEY,
    };
  return ok(out);
}

function problem(name: string, message: string): Result<never, EnvFailure> {
  const problems = [EnvProblems.make("missing", message, { name })];
  return err(EnvFailures.make("env_invalid", message, { problems }));
}
