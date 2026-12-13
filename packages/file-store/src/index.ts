// Atomic file replacement behind the AtomicFs seam, and versioned JSON documents. Node only.
export {
  type AtomicFs,
  type AtomicWriteOptions,
  createFileAtomicSync,
  type FileFailure,
  FileFailures,
  type FileStat,
  nodeAtomicFs,
  quarantine,
  writeFileAtomic,
  writeFileAtomicSync,
} from "./atomic.ts";
export {
  CROSS_PROCESS,
  type CrossProcess,
  type DocFailure,
  DocFailures,
  type DocumentChange,
  type DocumentRead,
  type JsonDocument,
  type JsonDocumentOptions,
  jsonDocument,
  type UpdateOptions,
} from "./document.ts";
