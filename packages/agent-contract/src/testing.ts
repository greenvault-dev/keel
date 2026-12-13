// agent-contract/testing (neutral): the contracts of the four seams this package owns (backend,
// messages-client, mcp-client-factory, model-step-meter), their describe functions, the event-stream
// invariants and the conformance roles. The fakes live in ./testing/<seam>.
import { type RunOptions, runContract, type TestApi } from "@keel-kit/contract-kit";
import type { Capabilities } from "./backend.ts";
import { backendContract } from "./contracts/backend.ts";
import {
  type McpClientFactorySubject,
  mcpClientFactoryContract,
} from "./contracts/mcp-client-factory.ts";
import { type MessagesClientFactory, messagesClientContract } from "./contracts/messages-client.ts";
import {
  type ModelStepMeterSubject,
  modelStepMeterContract,
} from "./contracts/model-step-meter.ts";
import { type BackendFactory, excusedRoles } from "./contracts/roles.ts";

export { backendContract } from "./contracts/backend.ts";
export { checkEventInvariants } from "./contracts/invariants.ts";
export {
  type EchoInput,
  MCP_CONFORMANCE_TOOLS,
  type McpClientFactorySubject,
  mcpClientFactoryContract,
} from "./contracts/mcp-client-factory.ts";
export {
  MESSAGES_SCENARIOS,
  type MessagesClientFactory,
  type MessagesClientSubject,
  type MessagesScenario,
  messagesClientContract,
} from "./contracts/messages-client.ts";
export {
  METER_REQUEST,
  type ModelStepMeterSubject,
  modelStepMeterContract,
} from "./contracts/model-step-meter.ts";
export {
  type BackendFactory,
  type BackendSubject,
  CONFORMANCE_ROLES,
  CONFORMANCE_SERVER,
  CONFORMANCE_TOOL,
  type ConformanceRole,
  excuse,
  excusedRoles,
} from "./contracts/roles.ts";
export { ConformanceError } from "./contracts/support.ts";

type Make<S> = () => S | Promise<S>;

/**
 * Options of a backend run. With `capabilities` (what the backend announces), the roles they excuse are
 * reported as skipped with their reason; without, an excused role passes after checking only what applies.
 */
export interface BackendRunOptions extends RunOptions {
  readonly capabilities?: Capabilities;
}

export const describeBackendConformance = (
  make: Make<BackendFactory>,
  api: TestApi,
  o?: BackendRunOptions,
): void => {
  const { capabilities, ...rest } = o ?? {};
  const skip = [
    ...(rest.skip ?? []),
    ...(capabilities === undefined ? [] : excusedRoles(capabilities)),
  ];
  runContract(backendContract, make, api, { ...rest, skip });
};
export const describeMessagesClientConformance = (
  make: Make<MessagesClientFactory>,
  api: TestApi,
  o?: RunOptions,
): void => runContract(messagesClientContract, make, api, o);
export const describeMcpClientFactoryConformance = (
  make: Make<McpClientFactorySubject>,
  api: TestApi,
  o?: RunOptions,
): void => runContract(mcpClientFactoryContract, make, api, o);
export const describeModelStepMeterConformance = (
  make: Make<ModelStepMeterSubject>,
  api: TestApi,
  o?: RunOptions,
): void => runContract(modelStepMeterContract, make, api, o);
