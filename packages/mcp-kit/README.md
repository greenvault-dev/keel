# @keel-kit/mcp-kit

## Purpose

Connect an agent to MCP tools over Streamable HTTP or stdio. Serve the same in-process tool definitions through either transport.

## Install

```sh
pnpm add --save-exact @keel-kit/mcp-kit@<version>
```

Use matching agent-contract, agent-stdio, base, result and log peers. The MCP SDK ships as a pinned dependency. The standard Node spawner also needs proc.

## API

```ts
import { systemClock, systemRandom } from "@keel-kit/base";
import { createMcpClientFactory, httpConnector, serveInprocTools } from "@keel-kit/mcp-kit";
import { listenLoopback } from "@keel-kit/mcp-kit/node";

const handler = serveInprocTools(tools, { name: "tools", version: "1" });
const listener = await listenLoopback(handler, { random: systemRandom });
const factory = createMcpClientFactory({ connectors: { http: httpConnector({ fetch }) }, clock: systemClock });
try {
  const result = await factory.connect("tools", {
    transport: "http", url: listener.url, headers: { Authorization: "Bearer " + listener.bearer },
  }, signal);
  if (result.ok) {
    try { await result.value.listTools(signal); }
    finally { await result.value.close(); }
  }
} finally { await listener.close(); }
```

The HTTP handler accepts POST and returns JSON. It creates a stateless server per request and passes `context(req)` and the abort signal to each tool. Supply `bearer` when mounting the handler directly. The loopback listener checks its own random bearer, Host and any Origin before forwarding. Keep the token out of logs. Tools need object input schemas. A tool may return a string, any JSON value or a list of MCP content blocks. The first two reach the caller as one text block. Tools of family `read` and `search` carry the standard `readOnlyHint`, over HTTP and stdio, so an engine that heeds it can run them without a question. A tool with `askFirst` never carries it, so that the engine still asks. Invalid input fails before the tool runs. A tool error is an answer with `isError`.

## Seams

Inject fetch and a clock. For Node, supply `stdioConnector({ spawner, env })` with an explicit base environment. The server spec overrides those entries. Closing the connection first sends EOF and allows 500 ms for cleanup, then stops the process group with a further 500 ms TERM grace. Both windows are estimates. `serveInprocToolsStdio(tools, { name, version })` serves the current process. Reserve stdout for protocol messages. In a dedicated server process, call `exitOnStdinEnd({ clock, graceMs, watchdog: true, onClose: () => server.close() })` to bound cleanup. The returned function disarms the listener and any pending deadline.

## Testing

Both connectors run agent-contract's MCP client factory contract against local SDK servers. The tests also check tool cancellation and the EOF deadline with a fake clock.

## Lessons

An aborted HTTP caller can leave a tool working on the server. Cancelling the original POST lets the request signal reach the tool even when a separate cancellation notification has no session. A detached watchdog can stop a server whose cleanup blocks its own event loop.
