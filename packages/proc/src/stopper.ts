// The Stopper seam: how a resource type is shut down. Each device package registers one per resource type;
// proc itself knows no resource. A registry is closed over the types it was made with.
import { invariant } from "@keel-kit/result";

/** Stops one resource by id. stop is idempotent; isGone is true once the resource no longer runs. */
export interface Stopper {
  stop(id: string): Promise<void>;
  isGone(id: string): Promise<boolean>;
}

export interface StopperRegistry<T extends string> {
  /** Registers the stopper of type t. An unknown type or a second registration is an InvariantError. */
  register(t: T, s: Stopper): void;
  get(t: T): Stopper | undefined;
}

/** A registry for exactly these resource types. */
export function createStopperRegistry<T extends string>(types: readonly T[]): StopperRegistry<T> {
  const known = new Set<string>(types);
  const table = new Map<string, Stopper>();
  return {
    register(t, s) {
      invariant(known.has(t), `no resource type "${t}" in this registry`);
      invariant(!table.has(t), `a stopper for "${t}" is already registered`);
      table.set(t, s);
    },
    get: (t) => table.get(t),
  };
}
