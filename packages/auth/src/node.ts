import * as crypto from "node:crypto";
import { createLimiter, type Random, systemRandom } from "@keel-kit/base";
import type { Secret } from "@keel-kit/env";
import { invariant } from "@keel-kit/result";
import type { AuthCrypto } from "./model.ts";

export type LegacyVerifier = (password: Secret, encoded: string) => Promise<boolean>;
const parameters = { memory: 19456, passes: 2, parallelism: 1 };
type Params = typeof parameters;
const encode = (value: Buffer) => value.toString("base64").replace(/=+$/, "");
function derive(password: Secret, nonce: Buffer, params: Params): Promise<Buffer> {
  return new Promise((resolve, reject) =>
    crypto.argon2(
      "argon2id",
      { ...params, message: password.reveal(), nonce, tagLength: 32 },
      (error, result) => (error ? reject(error) : resolve(result)),
    ),
  );
}
const refused = { ok: false, needsRehash: false };
const format =
  /^\$argon2id\$v=19\$m=([1-9]\d{0,4}),t=([1-9]\d?),p=([1-9])\$([a-zA-Z0-9+/]{22})\$([a-zA-Z0-9+/]{43})$/;
export function nodeAuthCrypto(
  o: { maxConcurrent?: number; legacy?: readonly LegacyVerifier[]; random?: Random } = {},
): AuthCrypto {
  invariant(typeof crypto.argon2 === "function", "nodeAuthCrypto requires Node 24.7 or later");
  const limiter = createLimiter({ concurrency: o.maxConcurrent ?? 2 });
  async function run<T>(work: () => Promise<T>): Promise<T> {
    const result = await limiter.run(work);
    invariant(result.ok, "auth crypto queue interrupted");
    return result.value;
  }
  return {
    hashToken: (token) => crypto.createHash("sha256").update(token).digest("hex"),
    hashPassword: (password) =>
      run(async () => {
        const salt = Buffer.from((o.random ?? systemRandom).bytes(16));
        const tag = await derive(password, salt, parameters);
        return `$argon2id$v=19$m=${parameters.memory},t=${parameters.passes},p=${parameters.parallelism}$${encode(salt)}$${encode(tag)}`;
      }),
    verifyPassword: (password, phc) =>
      run(async () => {
        if (phc.length > 512) return refused;
        const match = format.exec(phc);
        if (!match) {
          if (!phc.startsWith("$argon2"))
            for (const legacy of o.legacy ?? [])
              if (await legacy(password, phc)) return { ok: true, needsRehash: true };
          return refused;
        }
        const memory = Number(match[1]),
          passes = Number(match[2]),
          parallelism = Number(match[3]);
        if (memory < 8 * parallelism || memory > 65536 || passes > 6 || parallelism > 4)
          return refused;
        const salt = Buffer.from(match[4] ?? "", "base64"),
          tag = Buffer.from(match[5] ?? "", "base64");
        if (encode(salt) !== match[4] || encode(tag) !== match[5]) return refused;
        const actual = await derive(password, salt, { memory, passes, parallelism });
        const ok = crypto.timingSafeEqual(actual, tag);
        return {
          ok,
          needsRehash: ok && (memory < parameters.memory || passes < parameters.passes),
        };
      }),
  };
}
/** Legacy scrypt$<salt hex>$<key hex>, N=16384, r=8, p=1. */
export const scryptLegacy: LegacyVerifier = async (password, encoded) => {
  const match = /^scrypt\$([0-9a-f]{32})\$([0-9a-f]{128})$/i.exec(encoded);
  if (!match) return false;
  const salt = Buffer.from(match[1] ?? "", "hex"),
    expected = Buffer.from(match[2] ?? "", "hex");
  const key = await new Promise<Buffer>((resolve, reject) =>
    crypto.scrypt(password.reveal(), salt, 64, { N: 16384, r: 8, p: 1 }, (error, data) =>
      error ? reject(error) : resolve(data),
    ),
  );
  return crypto.timingSafeEqual(key, expected);
};
