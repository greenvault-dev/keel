export {
  buildArgv,
  type ClaudeCliBackend,
  type ClaudeCliOptions,
  type ClaudeCliSession,
  type ClaudeControlClient,
  createConfigDirs,
  ensureEngine,
  pin,
  resolveHome,
} from "./backend.ts";

import { resolvePinned } from "@keel-kit/cli-pin";
import { backend, type ClaudeCliBackend, type ClaudeCliOptions, pin } from "./backend.ts";
export function createClaudeCliBackend(o: ClaudeCliOptions): ClaudeCliBackend {
  return backend(o, () => {
    const resolved = resolvePinned(pin, o.cacheRoot ? { cacheRoot: o.cacheRoot } : {});
    return resolved.ok ? resolved.value.bin : undefined;
  });
}
