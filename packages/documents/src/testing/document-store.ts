import { jsonEqual } from "@keel-kit/base";
import { err, ok } from "@keel-kit/result";
import {
  DocumentFailures,
  type DocumentOperation,
  type DocumentState,
  type DocumentStore,
} from "../model.ts";
import { applyDocument } from "../operations.ts";

const unavailable = () => err(DocumentFailures.make("unavailable", "Document unavailable."));

/** One authorized document, with a durable result per successful operation. */
export function memoryDocumentStore(seed: DocumentState): DocumentStore {
  let state = structuredClone(seed);
  const receipts = new Map<string, { operation: DocumentOperation; state: DocumentState }>();
  return {
    async load(id) {
      return state.id === id ? ok(structuredClone(state)) : unavailable();
    },
    async apply(operation) {
      if (operation.documentId !== state.id) return unavailable();
      const receipt = receipts.get(operation.id);
      if (receipt)
        return jsonEqual(operation, receipt.operation)
          ? ok(structuredClone(receipt.state))
          : err(DocumentFailures.make("invalid", "Operation ID reused."));
      const result = applyDocument(state, operation);
      if (!result.ok) return result;
      state = result.value;
      receipts.set(operation.id, { operation: structuredClone(operation), state });
      return ok(structuredClone(state));
    },
  };
}
