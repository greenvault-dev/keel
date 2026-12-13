/// <reference types="node" />
// Node subpath: request and job context kept in AsyncLocalStorage. It needs no pino, so every Logger on
// node (the pino adapter, createJsonLogger, memoryLogger) can show the same context.

import { AsyncLocalStorage } from "node:async_hooks";
import type { Fields, RunWithContext } from "./index.ts";

const store = new AsyncLocalStorage<Readonly<Fields>>();
const EMPTY: Readonly<Fields> = Object.freeze({});

/**
 * Runs fn with fields bound to every line logged inside it, across awaits. Nested calls merge, the
 * inner value winning. The request or job id goes here, once, at the edge.
 */
export const withLogContext: RunWithContext = (fields, fn) =>
  store.run(Object.freeze({ ...logContext(), ...fields }), fn);

/** The fields bound by the innermost withLogContext, or an empty object outside one. */
export function logContext(): Readonly<Fields> {
  return store.getStore() ?? EMPTY;
}
