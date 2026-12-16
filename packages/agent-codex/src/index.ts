import { backend, binary, type CodexBackend, type CodexOptions } from "./backend.ts";

export {
  type CodexBackend,
  type CodexOptions,
  type CodexSession,
  ensureEngine,
  pin,
  resolveHome,
} from "./backend.ts";
export type { CodexMethods } from "./methods.ts";
export { CODEX_TOOLS, type CodexNotification } from "./protocol.ts";
export type { CodexRpcClient } from "./rpc.ts";
export function createCodexBackend(o: CodexOptions): CodexBackend {
  return backend(o, () => binary(o));
}
