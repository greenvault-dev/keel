// MachineProvider: the seam to whoever rents out machines. ./testing holds its contract and the fake.
import type { Result } from "@keel-kit/result";
import type { BurstFailure } from "./failures.ts";

/** `waiting` covers everything before a machine runs, a wait for capacity included. */
export type MachineState = "waiting" | "running" | "stopped" | "leaving";

export interface Machine {
  readonly name: string;
  readonly state: MachineState;
  /** The provider's own word for the state, for a person to read. */
  readonly detail: string;
  readonly size: string;
  /** Where ssh reaches it, once known. */
  readonly address: string | undefined;
  readonly user: string;
}

export interface MachineSpec {
  readonly name: string;
  readonly size: string;
  /** A stock image of the provider, or one made by capture. */
  readonly image: string;
  /** An OpenSSH public key that may log in. */
  readonly publicKey: string;
  /** Default: what the size comes with. */
  readonly diskGib?: number;
}

export type ImageState = "missing" | "creating" | "ready" | "failed";

/** Every call may fail with `unauthorized` or `provider`; none throws for an expected outcome. */
export interface MachineProvider {
  create(spec: MachineSpec): Promise<Result<void, BurstFailure>>;
  get(name: string): Promise<Result<Machine | undefined, BurstFailure>>;
  /** Every machine the provider is set up to see (Ubicloud: one location), those burst did not start included. */
  list(): Promise<Result<readonly Machine[], BurstFailure>>;
  /** Deletes the machine and its disk. A machine that is already gone counts as deleted. */
  destroy(name: string): Promise<Result<void, BurstFailure>>;
  stop(name: string): Promise<Result<void, BurstFailure>>;
  /** Starts saving a stopped machine's disk as the image's newest version. */
  capture(name: string, image: string): Promise<Result<void, BurstFailure>>;
  /** The state of the image's newest version. */
  imageState(image: string): Promise<Result<ImageState, BurstFailure>>;
  /** Deletes every version of the image except the newest ready one. */
  pruneImage(image: string): Promise<Result<void, BurstFailure>>;
}
