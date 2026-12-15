import type { PasskeyStore, StoredPasskey } from "../index.ts";
export function memoryPasskeyStore(): PasskeyStore {
  const rows = new Map<string, StoredPasskey>();
  let serial = 0;
  return {
    async insert(i) {
      if ([...rows.values()].some((r) => r.credentialId === i.credentialId)) return "";
      const id = String(++serial);
      rows.set(id, {
        ...structuredClone(i),
        id,
        label: i.label ?? null,
        createdAt: i.createdAt ?? 0,
        lastUsedAt: null,
      });
      return id;
    },
    async listForAccount(id) {
      return structuredClone(
        [...rows.values()]
          .filter((r) => r.accountId === id)
          .toSorted((a, b) => a.createdAt - b.createdAt || a.id.localeCompare(b.id)),
      );
    },
    async findByCredentialId(id) {
      return structuredClone([...rows.values()].find((r) => r.credentialId === id) ?? null);
    },
    async updateCounter(id, n, at) {
      const r = rows.get(id);
      if (!r || !(n > r.counter || (!n && !r.counter))) return false;
      rows.set(id, { ...r, counter: n, lastUsedAt: at });
      return true;
    },
    async remove({ id, accountId }) {
      return rows.get(id)?.accountId === accountId && rows.delete(id);
    },
  };
}
