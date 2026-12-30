// The contract every MachineProvider runs, and the fake that keeps burst's tests off the network.
import {
  type Contract,
  defineContract,
  type RunOptions,
  runContract,
  type TestApi,
} from "@keel-kit/contract-kit";
import { err, ok, type Result } from "@keel-kit/result";
import type { BurstFailure } from "./failures.ts";
import type { ImageState, Machine, MachineProvider, MachineSpec } from "./provider.ts";

export interface FakeProviderOptions {
  /** How many `get` calls a new machine answers with `waiting`. Default 0. */
  readonly bootPolls?: number;
}

export interface FakeProvider extends MachineProvider {
  readonly machines: ReadonlyMap<string, Machine>;
  /** Every spec create was called with, oldest first. */
  readonly created: readonly MachineSpec[];
  /** Every name destroy was called with, oldest first. */
  readonly destroyed: readonly string[];
  readonly images: ReadonlySet<string>;
  /** The next calls of a method fail with this, one per entry. */
  fail(method: "create" | "get" | "destroy", error: BurstFailure, times?: number): void;
}

const reply = async <T>(answer: T): Promise<Result<T, BurstFailure>> => Promise.resolve(ok(answer));

export function fakeProvider(o?: FakeProviderOptions): FakeProvider {
  const machines = new Map<string, Machine>();
  const polls = new Map<string, number>();
  const created: MachineSpec[] = [];
  const destroyed: string[] = [];
  const images = new Set<string>();
  const failures: Record<"create" | "get" | "destroy", BurstFailure[]> = {
    create: [],
    get: [],
    destroy: [],
  };
  const set = (name: string, change: Partial<Machine>): void => {
    const m = machines.get(name);
    if (m !== undefined) machines.set(name, { ...m, ...change });
  };
  return {
    machines,
    created,
    destroyed,
    images,
    fail(method, error, times = 1) {
      for (let i = 0; i < times; i += 1) failures[method].push(error);
    },
    async create(spec) {
      created.push(spec);
      const waiting = { state: "waiting", detail: "creating", address: undefined } as const;
      machines.set(spec.name, { name: spec.name, size: spec.size, user: "fake", ...waiting });
      polls.set(spec.name, o?.bootPolls ?? 0);
      const f = failures.create.shift();
      return f === undefined ? reply(undefined) : err(f);
    },
    async get(name) {
      const f = failures.get.shift();
      if (f !== undefined) return err(f);
      const left = polls.get(name);
      if (left === 0) {
        set(name, { state: "running", detail: "running", address: "127.0.0.1" });
        polls.delete(name);
      } else if (left !== undefined) polls.set(name, left - 1);
      return reply(machines.get(name));
    },
    list: async () => reply([...machines.values()]),
    async destroy(name) {
      destroyed.push(name);
      const f = failures.destroy.shift();
      if (f !== undefined) return err(f);
      machines.delete(name);
      return reply(undefined);
    },
    async stop(name) {
      set(name, { state: "stopped", detail: "stopped" });
      return reply(undefined);
    },
    async capture(_name, image) {
      images.add(image);
      return reply(undefined);
    },
    imageState: async (image) => reply<ImageState>(images.has(image) ? "ready" : "missing"),
    pruneImage: async () => reply(undefined),
  };
}

export interface ProviderSubject {
  readonly provider: MachineProvider;
  /** A spec whose machine may be created; each case gets its own name. */
  readonly spec: MachineSpec;
  /** Waits between two looks at a machine. A fake needs no wait. */
  readonly pause: () => Promise<void>;
}

function value<T>(r: Result<T, BurstFailure>): T {
  if (!r.ok) throw new Error(`${r.error.kind}: ${r.error.message}`);
  return r.value;
}

/** Against a real provider this rents machines and costs money. */
export const providerContract: Contract<ProviderSubject> = defineContract<ProviderSubject>(
  "machine provider",
  [
    {
      name: "a created machine is listed, runs with an address and is gone after destroy",
      async run({ provider, spec, pause }, ctx) {
        ctx.onCleanup(async () => {
          await provider.destroy(spec.name);
        });
        value(await provider.create(spec));
        ctx.equal(
          value(await provider.list()).some((m) => m.name === spec.name),
          true,
        );
        let m = value(await provider.get(spec.name));
        while (m?.state === "waiting" && !ctx.signal.aborted) {
          await pause();
          m = value(await provider.get(spec.name));
        }
        ctx.equal([m?.state, m?.size, typeof m?.address], ["running", spec.size, "string"]);
        value(await provider.destroy(spec.name));
        m = value(await provider.get(spec.name));
        while (m?.state === "leaving" && !ctx.signal.aborted) {
          await pause();
          m = value(await provider.get(spec.name));
        }
        ctx.equal(m, undefined);
      },
    },
    {
      name: "a machine that does not exist reads as undefined and counts as deleted",
      async run({ provider, spec }, ctx) {
        ctx.equal(value(await provider.get(spec.name)), undefined);
        ctx.equal((await provider.destroy(spec.name)).ok, true);
      },
    },
    {
      name: "an image nobody saved is missing",
      async run({ provider }, ctx) {
        ctx.equal(value(await provider.imageState("keel-burst-no-such-image")), "missing");
      },
    },
  ],
);

export const describeProviderConformance = (
  make: () => ProviderSubject | Promise<ProviderSubject>,
  api: TestApi,
  o?: RunOptions,
): void => runContract(providerContract, make, api, o);
