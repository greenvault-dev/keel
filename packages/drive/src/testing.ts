// The Driver contract and the grammar table. Every Driver implementation, real or fake, runs the same
// cases; the fake lives in ./testing/driver.
import { type RunOptions, runContract, type TestApi } from "@keel-kit/contract-kit";
import { type DriverSubject, driverContract } from "./contracts/driver.ts";

export { type DriverSubject, driverContract } from "./contracts/driver.ts";
export { type GrammarRow, type GrammarTable, grammarTable } from "./contracts/grammar-table.ts";

/** Runs driverContract against an implementation; `make` starts a fresh driver for each case. */
export const describeDriverConformance = (
  make: () => DriverSubject | Promise<DriverSubject>,
  api: TestApi,
  o?: RunOptions,
): void => runContract(driverContract, make, api, o);
