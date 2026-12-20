import { jsonEqual } from "@keel-kit/base";
import { err, ok } from "@keel-kit/result";
import { DocumentFailures } from "../model.ts";
import type { OriginQuery, OriginResolver } from "../tasks.ts";

/** Seed only the links that this reader may follow. */
export function memoryOriginResolver(seed: (OriginQuery & { text: string })[]): OriginResolver {
  const links = structuredClone(seed);
  return {
    async resolve(query) {
      const link = links.find(({ text: _, ...target }) => jsonEqual(target, query));
      if (!link) return err(DocumentFailures.make("unavailable", "Request unavailable."));
      return ok({ text: link.text, origin: structuredClone(link.origin) });
    },
  };
}
