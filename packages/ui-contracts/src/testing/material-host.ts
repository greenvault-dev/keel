// ui-contracts/testing/material-host (neutral): a MaterialHost that grants what is asked, or solid while the
// test says transparency is reduced, within an optional frost budget.

import type { Cancel } from "@keel-kit/base";
import { InvariantError } from "@keel-kit/result/invariant";
import { MATERIALS, type Material } from "@keel-kit/tokens";
import type { MaterialHandle, MaterialHost } from "../seams.ts";

export interface MaterialRegistration {
  readonly handle: MaterialHandle;
  readonly material: Material;
  readonly priority: number;
}

export interface FakeMaterialHost extends MaterialHost {
  /** The live registrations, in registration order. */
  registered(): readonly MaterialRegistration[];
  /** The material last granted to a handle id, or undefined when it is not registered. */
  granted(id: string): Material | undefined;
  /** While on, every surface is granted "solid", as under reduced transparency; each live handle is told. */
  solid(on: boolean): void;
}

/**
 * A fake MaterialHost. With `frostBudget`, at most that many surfaces hold frost at once: the highest
 * priorities, the earlier registration on a tie; the others get "hairline" until one leaves. Every handle whose
 * grant changes is applied again. A budget that is not a non-negative integer, a material outside tokens'
 * MATERIALS, a priority that is not finite, or a second live handle under an id in use throws InvariantError,
 * as a real host's contract would fail it. The same handle registering again replaces its registration.
 */
export function fakeMaterialHost(o?: { readonly frostBudget?: number }): FakeMaterialHost {
  const budget = o?.frostBudget ?? Number.POSITIVE_INFINITY;
  if (budget !== Number.POSITIVE_INFINITY && (!Number.isInteger(budget) || budget < 0))
    throw new InvariantError(
      `fakeMaterialHost: frostBudget ${budget} is not a non-negative integer`,
    );
  const live: MaterialRegistration[] = [];
  const grants = new Map<string, Material>();
  let solidOnly = false;

  const decide = (): Map<MaterialRegistration, Material> => {
    const frost = live
      .filter((r) => r.material === "frost")
      .toSorted((a, b) => b.priority - a.priority || live.indexOf(a) - live.indexOf(b))
      .slice(0, budget);
    return new Map(
      live.map((r): [MaterialRegistration, Material] => [
        r,
        solidOnly
          ? "solid"
          : r.material === "frost" && !frost.includes(r)
            ? "hairline"
            : r.material,
      ]),
    );
  };

  /** Applies the grants; `fresh` is told even when its grant equals what its id held before. */
  const settle = (fresh?: MaterialRegistration): void => {
    for (const [r, m] of decide()) {
      if (r !== fresh && grants.get(r.handle.id) === m) continue;
      grants.set(r.handle.id, m);
      r.handle.apply(m);
    }
  };

  return {
    registered: () => [...live],
    granted: (id) => grants.get(id),
    solid(on) {
      solidOnly = on;
      settle();
    },
    register(handle, material, priority): Cancel {
      if (!(MATERIALS as readonly unknown[]).includes(material))
        throw new InvariantError(
          `fakeMaterialHost: material ${JSON.stringify(material)} is not one of ${MATERIALS.join(", ")}`,
        );
      if (typeof priority !== "number" || !Number.isFinite(priority))
        throw new InvariantError(`fakeMaterialHost: priority ${String(priority)} is not finite`);
      const earlier = live.findIndex((x) => x.handle.id === handle.id);
      if (earlier !== -1 && live[earlier]?.handle !== handle)
        throw new InvariantError(
          `fakeMaterialHost: handle id ${JSON.stringify(handle.id)} is already registered by another live handle; give each surface its own id (two open instances of one sheet need two)`,
        );
      const r: MaterialRegistration = { handle, material, priority };
      // The same handle registering again replaces its registration; the earlier Cancel then does nothing.
      if (earlier !== -1) live.splice(earlier, 1);
      live.push(r);
      settle(r);
      return () => {
        const at = live.indexOf(r);
        if (at === -1) return;
        live.splice(at, 1);
        grants.delete(handle.id);
        settle();
      };
    },
  };
}
