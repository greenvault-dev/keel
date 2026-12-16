# @keel-kit/approval-gate

## Purpose

Bind an effect to the exact proposal a person reviewed. The gate can apply an effect after approval, reserve it for a later tool call, or answer a permission request while an agent waits.

## Install

Install `@keel-kit/approval-gate` with its peers and Zod. Add `@keel-kit/contract-kit` to run the store contract. The root is platform neutral and requires WebCrypto.

## API

Define each kind with a JSON schema, a mode and optionally an applier. A deferred kind without an applier is reserved for `consume`. Use strict object schemas with stable outputs. Only exclude fields from `hashInput` when they cannot change the effect. Hashing uses SHA-256 over the UTF-8 stable JSON of the pair `[kind, payload]`.

Save this example as `rename.mts` in a project with the packages above and run `node rename.mts`. It uses in-memory stores and a simulated reviewer. The notebook keeps its original title until the approved effect runs. In an application, display the proposed change, wait for an explicit decision and obtain the actor from the authenticated session.

```ts
import { createGate, defineKind, proposalEventTypes } from "@keel-kit/approval-gate";
import { memoryProposalStore } from "@keel-kit/approval-gate/testing/proposal-store";
import { systemClock as clock, systemIds } from "@keel-kit/base";
import { composeVersionOf, createEventLog, createSink } from "@keel-kit/event-log";
import { memoryLogStore } from "@keel-kit/event-log/testing/log-store";
import { z } from "zod";

const events = memoryLogStore({ clock, versionOf: composeVersionOf(proposalEventTypes) });
const log = createEventLog({
  reader: events, writer: events, clock, maxQueued: 16,
  readPage: { limit: 50, maxBytes: 65536 },
});
const notebook = { title: "Untitled" };
const rename = defineKind({
  mode: "deferred",
  editable: true,
  schema: z.strictObject({ title: z.string().min(1) }),
  async apply(payload) {
    notebook.title = payload.title;
    return { status: "done" };
  },
});
const gate = createGate({
  kinds: { rename },
  store: memoryProposalStore(), ids: systemIds, clock, maxOpenPerKey: 1,
  canDecide: actor => actor === "reviewer",
  sinkFor: key => createSink(log, key),
  async respond() { throw new Error("No live session in this example"); },
});
const title = "East lagoon";
const open = await gate.propose({ kind: "rename", key: "trip", payload: { title }, summary: title });
if (!open.ok) throw new Error("Could not propose a rename");
const { id, hash, summary } = open.value;
console.log("Proposed title", summary, "Current title", notebook.title);

// Simulate the reviewer choosing Approve for this exact proposal.
const decision = await gate.approve(id, hash, "reviewer");
if (!decision.ok || !decision.value.run) throw new Error("Rename was not approved");
const outcome = await decision.value.run();
console.log(outcome.status, notebook.title); // done East lagoon
```

Supply the authenticated actor and the hash displayed at review time to `approve(id, hash, actor, { edited })`. The edit is optional. When successful, schedule the returned `run` once if present. Its promise is shared by repeat calls. A failed delivery with unknown outcome needs `resolve(id, actor, "landed" | "abandoned")`. For partial or resumable interrupted work, approve the current hash again. Implement idempotent resume using the stored progress and proposal ID. Read the stored record when an applier needs progress. A kind without an explicit safe `afterInterrupt` decision becomes uncertain after a crash.

Use `proposalTool` to compose an effect and `gatedTool` to claim an approved payload exactly once. Custom callers of `consume` must call `settle`. An approval stays in process. Verify with `approvalMatches(approval, record)`. A cast never grants approval. In the guards owners configuration include `ownerRule({ id: "approval-cast", pattern: /\bas\s+Approval\b/, ...options })` to flag casts.

## Seams

Supply a store, clock, IDs, an open limit per key, a trusted `canDecide`, and `sinkFor` using `proposalEventTypes`. Only expose safe summaries, editable fields and progress to readers. Wire `gate.policy(toolKinds, fallback)`, `ownsRequest: gate.ownsRequest` and `taps: [gate.observe]` into the manager. Pass `respond: (...args) => manager.ownerRespond(...args)` to the gate. Use a closure to complete the cycle. The manager owns in-turn deadlines.

At startup call `gate.recover()` before accepting traffic and schedule `gate.sweep()` for deferred deadlines. Run one active gate per key. A multi-writer store must enforce uniqueness and capacity transactionally. Each replace advances the version by one. The settlement callback is for the application to refresh views or schedule follow-up work.

## Testing

Use `memoryProposalStore()` from `./testing/proposal-store`. Run `describeProposalStoreConformance(make, api)` from `./testing` with a fresh store per case. The package tests also drive a session manager with a scripted backend and an event log.

## Lessons

A crash between applying and saving the outcome leaves the effect in doubt. Record progress before each irreversible step and make the recovery decision explicit. Replaying a request just because a client lost the response can repeat the effect.
