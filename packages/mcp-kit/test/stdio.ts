import { MCP_CONFORMANCE_TOOLS } from "@keel-kit/agent-contract/testing";
import { systemClock } from "@keel-kit/base";
import { exitOnStdinEnd, serveInprocToolsStdio } from "../src/node.ts";

const server = serveInprocToolsStdio(MCP_CONFORMANCE_TOOLS, { name: "tools", version: "1" });
exitOnStdinEnd({
  clock: systemClock,
  graceMs: 500,
  watchdog: false,
  onClose: () => server.close(),
});
