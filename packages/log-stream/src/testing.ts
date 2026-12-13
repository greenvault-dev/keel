// log-stream/testing (neutral): the transport and follow contracts. Every LogTransport, real or fake, runs
// the same cases against the serve loop; the in-process fake lives in ./testing/transport.
import { type RunOptions, runContract, type TestApi } from "@keel-kit/contract-kit";
import { followContract } from "./contracts/follow.ts";
import { type TransportFactory, transportContract } from "./contracts/transport.ts";

export { followContract } from "./contracts/follow.ts";
export {
  type TransportFactory,
  type TransportUnderTest,
  transportContract,
} from "./contracts/transport.ts";

/** Runs transportContract against `make`, which wires a transport to the serve loop of the given log. */
export const describeTransportConformance = (
  make: TransportFactory,
  api: TestApi,
  o?: RunOptions,
): void => runContract(transportContract, () => make, api, o);

/** Runs followContract: follow() and createLogFeed over the transport `make` wires to the serve loop. */
export const describeFollowConformance = (
  make: TransportFactory,
  api: TestApi,
  o?: RunOptions,
): void => runContract(followContract, () => make, api, o);
