# @keel-kit/agent-contract

## Purpose

The neutral agent-session vocabulary every backend and every screen shares: commands, item-keyed events, requests and decisions, the stored event types, the transcript fold in `./transcript`, the model-call shapes in `./messages` and the dispatch wire in `./wire`. It owns the backend, model-client, tool-server-client and step-meter seams and their conformance kits.

## Install

```sh
pnpm add @keel-kit/agent-contract
```

Peers: `@keel-kit/base`, `@keel-kit/result`, `@keel-kit/log`, `@keel-kit/event-log` and `zod`; `@keel-kit/contract-kit` for `./testing` only.

Pin exact versions in applications. Available once keel's packages are published.

## API

| Entry | Platform | What it holds |
|---|---|---|
| `@keel-kit/agent-contract` | neutral | The session vocabulary: commands, events, requests, decisions, capabilities, start specs, the event-type registry |
| `@keel-kit/agent-contract/transcript` | neutral | LoggedEvent, Transcript, applyEvents |
| `@keel-kit/agent-contract/messages` | neutral | MessagesClient, MessagesRequest, MessagesChunk, MessagesFailures, ModelStepMeter, McpClientFactory, McpFailures |
| `@keel-kit/agent-contract/wire` | neutral | DispatchRequestSchema, SettledSchema |
| `@keel-kit/agent-contract/testing` | neutral | the contracts of the four seams and their describe functions, checkEventInvariants, CONFORMANCE_ROLES |
| `@keel-kit/agent-contract/testing/backend` | neutral | createScriptedBackend |
| `@keel-kit/agent-contract/testing/messages-client` | neutral | recordedMessagesClient |
| `@keel-kit/agent-contract/testing/mcp-client-factory` | neutral | fakeMcpClientFactory |
| `@keel-kit/agent-contract/testing/model-step-meter` | neutral | fakeModelStepMeter |
| `@keel-kit/agent-contract/testing/snapshot` | neutral | ContractSnapshot, diffSnapshot, formatDiff |

The full surface is in the package's section of the domain design document; it lands here as the package is built.

## Seams

- **AgentBackend** (`backend`), **MessagesClient** (`messages-client`), **McpClientFactory** (`mcp-client-factory`) and **ModelStepMeter** (`model-step-meter`), each with its contract and fake under `./testing`.
- BackendDeps.emit, Clock, IdSource and Logger are passed in.

## Testing

backendContract runs its named roles against any backend through describeBackendConformance; the other seams' contracts hold their fakes. Golden fold tests and exhaustiveness fixtures cover every closed set.

## Lessons

- One event vocabulary from agent to screen: the log stores events untranslated and the fold reads them.
