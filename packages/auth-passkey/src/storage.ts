import { decodeBase64url, encodeBase64url, randomToken, systemRandom } from "@keel-kit/base";
import { invariant } from "@keel-kit/result";
import { z } from "zod";
import type { PasskeyStore, StoredPasskey } from "./index.ts";
export function ddl(prefix: string): string {
  return `CREATE TABLE ${prefix}passkeys (
id TEXT PRIMARY KEY, account_id TEXT NOT NULL, credential_id TEXT NOT NULL UNIQUE,
public_key TEXT NOT NULL, counter BIGINT NOT NULL CHECK(counter >= 0),
transports TEXT, label TEXT, created_at BIGINT NOT NULL, last_used_at BIGINT);
CREATE INDEX passkeys_account ON ${prefix}passkeys (account_id, created_at);`;
}
const row = z.object({
  id: z.string(),
  account_id: z.string(),
  credential_id: z.string(),
  public_key: z.string(),
  counter: z.coerce.number(),
  label: z.string().nullable(),
  created_at: z.coerce.number(),
  last_used_at: z.coerce.number().nullable(),
  transports: z.string().nullable(),
});
function decode(raw: unknown): StoredPasskey {
  const r = row.parse(raw);
  const publicKey = decodeBase64url(r.public_key);
  invariant(publicKey, "invalid stored key");
  return {
    id: r.id,
    accountId: r.account_id,
    credentialId: r.credential_id,
    publicKey,
    counter: r.counter,
    createdAt: r.created_at,
    lastUsedAt: r.last_used_at,
    label: r.label,
    ...(r.transports ? { transports: z.array(z.string()).parse(JSON.parse(r.transports)) } : {}),
  };
}
export function sqlStore(
  prefix: string,
  query: (sql: string, args: (string | number | null)[]) => Promise<unknown[]>,
): PasskeyStore {
  const table = prefix + "passkeys";
  return {
    async insert(i) {
      const id = randomToken(systemRandom);
      const result = await query(
        `INSERT INTO ${table} (id,account_id,credential_id,public_key,counter,transports,label,created_at) VALUES (?,?,?,?,?,?,?,?) ON CONFLICT(credential_id) DO NOTHING RETURNING id`,
        [
          id,
          i.accountId,
          i.credentialId,
          encodeBase64url(i.publicKey),
          i.counter,
          i.transports ? JSON.stringify(i.transports) : null,
          i.label ?? null,
          i.createdAt ?? 0,
        ],
      );
      return result.length ? id : "";
    },
    async findByCredentialId(id) {
      const [r] = await query(`SELECT * FROM ${table} WHERE credential_id=?`, [id]);
      return r ? decode(r) : null;
    },
    async listForAccount(id) {
      return (
        await query(`SELECT * FROM ${table} WHERE account_id=? ORDER BY created_at,id`, [id])
      ).map(decode);
    },
    async updateCounter(id, n, at) {
      return (
        (
          await query(
            `UPDATE ${table} SET counter=?,last_used_at=? WHERE id=? AND (counter<? OR (counter=0 AND ?=0)) RETURNING id`,
            [n, at, id, n, n],
          )
        ).length > 0
      );
    },
    async remove({ id, accountId }) {
      return (
        (
          await query(`DELETE FROM ${table} WHERE id=? AND account_id=? RETURNING id`, [
            id,
            accountId,
          ])
        ).length > 0
      );
    },
  };
}
