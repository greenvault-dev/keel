import { err, ok } from "@keel-kit/result";
import { ClaimFailures, type ClaimTransport, type UiAnswer } from "../index.ts";
export function memoryClaimTransport(
  requests: Record<string, string> = { request: "origin" },
): ClaimTransport & { answers: Map<string, UiAnswer> } {
  const answers = new Map<string, UiAnswer>(),
    claimed = new Set<string>();
  function check(id: string, tab: string) {
    if (!Object.hasOwn(requests, id) || answers.has(id))
      return err(ClaimFailures.make("unknown", "Closed", {}));
    if (requests[id] !== tab) return err(ClaimFailures.make("wrong_tab", "Wrong tab", {}));
    return ok(undefined);
  }
  return {
    answers,
    async claim(id, tab) {
      const r = check(id, tab);
      if (r.ok) claimed.add(id);
      return r;
    },
    async answer(id, tab, a) {
      const r = check(id, tab);
      if (!r.ok) return r;
      if (!claimed.has(id)) return err(ClaimFailures.make("wrong_tab", "Not claimed", {}));
      answers.set(id, a);
      return r;
    },
  };
}
