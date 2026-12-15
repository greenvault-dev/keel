import type { DispatchRequest } from "@keel-kit/agent-contract/wire";
import { ok } from "@keel-kit/result";
import type { ChatTransport, TransportResult } from "../index.ts";
export function memoryChatTransport(
  results: TransportResult[] = [],
): ChatTransport & { requests: DispatchRequest[] } {
  const requests: DispatchRequest[] = [];
  return {
    requests,
    async dispatch(req) {
      requests.push(req);
      return results.shift() ?? ok({ status: "ok" });
    },
  };
}
