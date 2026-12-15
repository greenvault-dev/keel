import { err, invariant, ok } from "@keel-kit/result";
import { type ProposalRecord, type ProposalStore, ProposalStoreFailures } from "../index.ts";
export function memoryProposalStore(): ProposalStore {
  const rows = new Map<string, ProposalRecord>();
  return {
    async create(r) {
      invariant(!rows.has(r.id), "duplicate proposal");
      rows.set(r.id, structuredClone(r));
    },
    async get(id) {
      return structuredClone(rows.get(id));
    },
    async byRequestKey(key, id) {
      return structuredClone([...rows.values()].find((r) => r.key === key && r.requestKey === id));
    },
    async list({ key, status }) {
      return structuredClone(
        [...rows.values()]
          .filter(
            (r) => (key === undefined || r.key === key) && (!status || status.includes(r.status)),
          )
          .toSorted((a, b) => a.createdAt - b.createdAt),
      );
    },
    async replace(next, version) {
      const r = rows.get(next.id);
      if (!r) return err(ProposalStoreFailures.make("missing", "unknown proposal"));
      if (r.version !== version || next.version !== version + 1)
        return err(ProposalStoreFailures.make("conflict", "version conflict"));
      rows.set(next.id, structuredClone(next));
      return ok(undefined);
    },
  };
}
