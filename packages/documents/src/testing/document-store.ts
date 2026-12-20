import { stableStringify } from "@keel-kit/base";
import { err, ok } from "@keel-kit/result";
import { DocumentFailures, type DocumentState, type DocumentStore } from "../model.ts";
import { applyDocument } from "../operations.ts";
import { applyWithReceipt, type DocumentReceipt } from "../receipts.ts";

const unavailable = () => err(DocumentFailures.make("unavailable", "Document unavailable."));

/** One authorized document. Receipts outlive successful writes and rejected commands alike. */
export function memoryDocumentStore(seed: DocumentState): DocumentStore {
  let state = structuredClone(seed);
  const entries = new Map<string, DocumentReceipt>();
  const receipts = {
    get: (id: string) => entries.get(id),
    put: (id: string, receipt: DocumentReceipt) => entries.set(id, receipt),
  };
  return {
    async load(id) {
      return state.id === id ? ok(structuredClone(state)) : unavailable();
    },
    async apply(operation) {
      if (operation.documentId !== state.id) return unavailable();
      const op = structuredClone(operation);
      const bytes = new TextEncoder().encode(stableStringify(op));
      const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
      return structuredClone(
        applyWithReceipt(state, receipts, op.id, digest.join("."), () => {
          const result = applyDocument(state, op);
          if (result.ok) state = result.value;
          return result;
        }),
      );
    },
  };
}
