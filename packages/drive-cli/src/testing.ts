import {
  type Contract,
  defineContract,
  type RunOptions,
  runContract,
  type TestApi,
} from "@keel-kit/contract-kit";
import type { Driver, Envelope } from "@keel-kit/drive";
import { main } from "./index.ts";

export { FakeDriver, type FakeScreen } from "@keel-kit/drive/testing/driver";
export const cliContract: Contract<() => Driver> = defineContract<() => Driver>("drive-cli", [
  {
    name: "session selection, URL refusal and owner consent",
    async run(driver, c) {
      const sessions = new Map<string, Driver>();
      let last: Envelope | undefined;
      const call = (...argv: string[]) =>
        main(
          argv,
          { HOME: process.cwd() },
          {
            driver,
            sessions,
            write: (e) => {
              last = e;
            },
          },
        );
      c.equal(await call("web", "start", "--as", "first"), 0);
      c.equal(await call("state"), 0);
      c.equal(await call("web", "start", "--as", "second"), 0);
      c.equal(await call("tree"), 2);
      c.equal(await call("state", "--on", "second"), 0);
      c.equal(await call("shot", "../escape", "--on", "first"), 2);
      c.equal(await call("tap", "https://example.org", "--on", "first"), 2);
      c.equal(await call("phone", "start"), 10);
      c.equal(last?.error?.kind, "NEEDS_OWNER");
      for (const name of sessions.keys()) c.equal(await call("stop", "--on", name), 0);
    },
  },
]);
export function describeCliConformance(
  make: () => () => Driver,
  api: TestApi,
  o?: RunOptions,
): void {
  runContract(cliContract, make, api, o);
}
