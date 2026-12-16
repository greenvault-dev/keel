import {
  type Contract,
  defineContract,
  type RunOptions,
  runContract,
  type TestApi,
} from "@keel-kit/contract-kit";
import { Rdp, type RdpTransport } from "./rdp.ts";
export const rdpContract: Contract<RdpTransport> = defineContract<RdpTransport>("rdp", [
  {
    name: "attaches to a page, evaluates through the target and settles after close",
    async run(transport, c) {
      const r = await Rdp.connect({ transport, target: { url: "about:blank" } });
      c.equal(r.ok, true, "connected");
      if (!r.ok) return;
      c.onCleanup(async () => r.value.close());
      const title = await r.value.eval("document.title");
      c.equal(title.ok && title.value, "Example", "page title");
      r.value.close();
      c.equal((await r.value.eval("document.title")).ok, false, "closed");
    },
  },
]);
export const describeRdpConformance = (
  make: () => RdpTransport | Promise<RdpTransport>,
  api: TestApi,
  o?: RunOptions,
): void => runContract(rdpContract, make, api, o);
