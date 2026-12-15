import { type Contract, defineContract, runContract, type TestApi } from "@keel-kit/contract-kit";
import {
  type PushApi,
  UPDATE_POLICIES,
  type UpdateDecision,
  type UpdateFacts,
  type UpdateSource,
} from "./index.ts";
export const updateSourceContract: Contract<UpdateSource> = defineContract<UpdateSource>(
  "update-source",
  [
    {
      name: "identifies and activates the offered build",
      async run(s, c) {
        const target = await s.check();
        c.equal(!!target && target !== s.current, true);
        if (target) c.equal((await s.activate(target)).ok, true);
      },
    },
  ],
);
export function describeUpdateSourceConformance(make: () => UpdateSource, api: TestApi): void {
  runContract(updateSourceContract, make, api);
}

export const pushApiContract: Contract<PushApi> = defineContract<PushApi>("push-api", [
  {
    name: "registration and removal are idempotent",
    async run(api, c) {
      const endpoint = "https://push.invalid/test";
      for (let i = 0; i < 2; i++) c.equal((await api.register({ endpoint }, "test")).ok, true);
      await api.unregister(endpoint);
      await api.unregister(endpoint);
    },
  },
]);
export function describePushApiConformance(make: () => PushApi, api: TestApi): void {
  runContract(pushApiContract, make, api);
}

const flags = [false, true];
export const UPDATE_TABLE: readonly [UpdateFacts, UpdateDecision][] = UPDATE_POLICIES.flatMap(
  (policy) =>
    flags.flatMap((held) =>
      flags.flatMap((safe) =>
        flags.map((marked): [UpdateFacts, UpdateDecision] => [
          { policy, held, safe, current: "a", available: "b", marker: marked ? "b" : null },
          marked
            ? "skip"
            : held
              ? "wait"
              : policy === "prompt"
                ? "prompt"
                : safe
                  ? "reload"
                  : "wait",
        ]),
      ),
    ),
);
export const STRATEGY_TABLE = [
  ["/api/private", "GET", "navigate", "bypass"],
  ["/assets/main.js", "POST", "cors", "bypass"],
  ["/assets/main.js", "GET", "cors", "cache-first"],
  ["/home", "GET", "navigate", "navigate"],
  ["/public/about", "GET", "cors", "network-first"],
  ["/other", "GET", "cors", "bypass"],
] as const;
