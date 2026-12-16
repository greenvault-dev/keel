import type { AuthStores, Records, Row } from "../storage.ts";

export function memoryRecords<T>(): Records<T> {
  const rows = new Map<string, Row<T>>();
  const find = (lookup: string) => [...rows.values()].find((r) => r.lookup === lookup);
  return {
    async get(id) {
      return structuredClone(rows.get(id) ?? null);
    },
    async find(lookup) {
      return structuredClone(find(lookup) ?? null);
    },
    async list(owner) {
      return structuredClone(
        [...rows.values()].filter((r) => owner === undefined || r.owner === owner),
      );
    },
    async put(row, expected) {
      const old = rows.get(row.id);
      if (
        expected === undefined
          ? old || find(row.lookup)
          : old?.revision !== expected || old.owner !== row.owner || old.lookup !== row.lookup
      )
        return false;
      rows.set(row.id, structuredClone(row));
      return true;
    },
    async remove(id, revision) {
      return rows.get(id)?.revision === revision && rows.delete(id);
    },
  };
}
export function memoryAuthStores(): AuthStores {
  return { accounts: memoryRecords(), sessions: memoryRecords(), links: memoryRecords() };
}
