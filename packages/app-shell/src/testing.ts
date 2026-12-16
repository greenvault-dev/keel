import { type Contract, defineContract, runContract, type TestApi } from "@keel-kit/contract-kit";
import type { Navigator, NavSource, Route } from "./index.ts";
export interface NavSubject {
  source: NavSource<string>;
  change(this: void): void;
}
export const ROUTE_TABLE: readonly Route[] = [
  { page: "home", params: {}, search: {} },
  { page: "topic", params: { id: "a/b + α" }, search: { q: "a & b", empty: "" } },
  { page: "settings", params: {}, search: { page: "2" } },
];
export const LAYER_TRACES = [
  ["drawer", "sheet", "overlay"],
  ["aside", "sheet", "overlay"],
  ["drawer", "aside", "menu"],
] as const;
export const navigatorContract: Contract<Navigator> = defineContract<Navigator>("navigator", [
  {
    name: "publishes committed routes and stops after cancellation",
    run(n, c) {
      let count = 0;
      const stop = n.subscribe(() => count++);
      for (const route of ROUTE_TABLE) {
        n.go(route);
        c.equal(n.current(), route);
      }
      stop();
      const before = count;
      n.go({ page: "home", params: {}, search: {} }, { replace: true });
      c.equal(count, before);
      c.equal(before > 0, true);
    },
  },
]);
export function describeNavigatorConformance(make: () => Navigator, api: TestApi): void {
  runContract(navigatorContract, make, api);
}

export const navSourceContract: Contract<NavSubject> = defineContract<NavSubject>("nav-source", [
  {
    name: "invalidates entries until cancelled",
    run({ source, change }, c) {
      let n = 0;
      const stop = source.subscribe(() => n++);
      const before = source.entries();
      change();
      c.equal(source.entries() !== before, true);
      stop();
      change();
      c.equal(n, 1);
    },
  },
]);
export function describeNavSourceConformance(make: () => NavSubject, api: TestApi): void {
  runContract(navSourceContract, make, api);
}
