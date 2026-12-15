import { type Contract, defineContract, runContract, type TestApi } from "@keel-kit/contract-kit";
import type { Form } from "@keel-kit/ui-contracts";
import { type FormSource, type KeyValueStorage, prefixed, safeStorage } from "./index.ts";

function fail(): never {
  throw new Error("blocked");
}
export const keyValueStorageContract: Contract<KeyValueStorage> = defineContract<KeyValueStorage>(
  "key-value-storage",
  [
    {
      name: "writes, overwrites and removes a key",
      run(s, ctx) {
        s.set("key", "1");
        ctx.equal(s.get("key"), "1", "written");
        s.set("key", "");
        ctx.equal(s.get("key"), "", "empty value");
        ctx.equal(s.keys().includes("key"), true, "listed");
        s.remove("key");
        ctx.equal(s.get("key"), null, "removed");
        ctx.equal(s.keys().includes("key"), false, "gone");
      },
    },
    {
      name: "prefixes have independent keys",
      run(s, ctx) {
        const a = prefixed(s, "a"),
          b = prefixed(s, "ab");
        a.set("x", "a");
        b.set("x", "b");
        ctx.equal(s.get("a.x"), "a", "physical key");
        a.remove("x");
        ctx.equal(a.keys(), [], "isolated");
        ctx.equal(b.get("x"), "b", "preserved");
      },
    },
    {
      name: "storage failures are contained",
      run(_, ctx) {
        const s = safeStorage({ get: fail, set: fail, remove: fail, keys: fail });
        s.set("x", "y");
        s.remove("x");
        ctx.equal(s.get("x"), null, "missing");
        ctx.equal(s.keys(), [], "empty");
      },
    },
  ],
);
export function describeKeyValueStorageConformance(
  make: () => KeyValueStorage,
  api: TestApi,
): void {
  runContract(keyValueStorageContract, make, api);
}

export interface FormSubject {
  source: FormSource;
  change(this: void): void | Promise<void>;
}
export const formSourceContract: Contract<FormSubject> = defineContract<FormSubject>(
  "form-source",
  [
    {
      name: "announces each change until cancelled",
      async run({ source, change }, ctx) {
        const seen: Form[] = [];
        const first = source.get();
        const cancel = source.subscribe((f) => seen.push(f));
        ctx.onCleanup(cancel);
        await change();
        const second = source.get();
        ctx.equal(second, first === "phone" ? "desktop" : "phone", "changed");
        cancel();
        await change();
        ctx.equal(seen, [second], "only the first change");
      },
    },
  ],
);
export function describeFormSourceConformance(make: () => FormSubject, api: TestApi): void {
  runContract(formSourceContract, make, api);
}

/** [operation, expected owner, expected inset] with a default height of 300. */
export const KEYBOARD_TRACES = [
  ["hold A", "A", 300],
  [320, "A", 320],
  ["freeze B", "B", 320],
  [0, "B", 320],
  ["release A", "B", 320],
  ["release B", null, 0],
  [320, null, 0],
] as const;
