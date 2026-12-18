# @keel-kit/agent-view

## Purpose

Offer a session tools for the visible page. The app supplies safe snapshots, actions, element anchors and navigation policy.

## Install

Install `@keel-kit/agent-view` and its toolkit peers at individually pinned compatible versions, plus Zod 4. React 19 is optional for `./react`.

## API

```ts
import { createViewRegistry, defineAction } from "@keel-kit/agent-view";
import { z } from "zod";

const registry = createViewRegistry();
let page = 1;
const cancel = registry.register({
  id: "reader",
  state: () => ({ page }),
  actions: [defineAction({
    name: "jump",
    description: "Go to a page",
    input: z.number().int().positive(),
    run(next) { page = next; return page; },
  })],
});
console.log(await registry.run("reader", "jump", 3));
cancel();
```

Mount `AgentViewProvider` and register each page with `useAgentView` from `./react`. On the server, supply `createUiRequestBroker` from `./server` with `sinkFor: key => createSink(log, key)`, a clock, unique IDs and a timeout in milliseconds. Compose `uiEventTypes` with the agent registry. Register `broker.tools()` and set `turnFor: (key, send, tab) => ({ context: { key, ...tab } })` in the session manager. The four tools describe views, run actions, highlight elements and navigate to local paths.

## Seams

Authenticate claim, answer and pending routes. Before forwarding, check session access and membership of the request in `broker.pending(key)`, bind tab identity to the caller and validate answers. A tab ID alone does not grant access. Use `createClaimer` with that transport, the tab's stable ID, feed subscription, pending query, registry, route, navigator and renderer highlighter. Dispose on teardown. Outward actions acknowledge after validation and before leaving. Their acknowledgement means accepted, not completed.

## Testing

Run `describeClaimTransportConformance` from `./testing` with an open request named `request` targeted at `origin`. Use `memoryClaimTransport` from `./testing/claim-transport` for component work.

## Lessons

Keep private state out of snapshots and tool input. The request input enters the log. Reload can repeat an unfinished operation, so make actions idempotent and require independent authorization for consequential changes.
