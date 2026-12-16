# @keel-kit/client-health

## Purpose

Capture reduced errors, liveness signals, invariant repairs and explicit user reports. A single vocabulary drives the client and the ingest parser.

## Install

Install `@keel-kit/client-health` and its toolkit peers at matching exact versions with Zod 4. Add React 19 for diagnostics and lifecycle for browser build metadata.

## API

```ts
import { createClientHealth, defineHealth } from "@keel-kit/client-health";
import { createReportParser } from "@keel-kit/client-health/server";
import { fakeHealthEnv } from "@keel-kit/client-health/testing/env";

const spec = defineHealth({ breadcrumbs: ["opened"], invariants: [] });
const env = fakeHealthEnv();
const health = createClientHealth(spec, env);
health.breadcrumb("opened", { count: 2 });
await health.report({ kind: "user", code: "problem" });
console.log(createReportParser(spec)(env.reports[0]).ok);
health.dispose();
```

For browsers, replace the fake with `browserEnv({ storage, endpoint, fetch, clock, form })` and call `installHealth(health)` from `./web`. Keep the returned cleanup. Pass `health.rootErrorOptions()` to the React root. Register `healthCopy` in CopyProvider and mount the DiagnosticsSection returned by `createDiagnostics({ ui, health })` from `./react`. Call `runInvariants()` at app checkpoints.

## Seams

Use an authenticated same-origin sender and account-scoped storage. On ingest limit the raw body to `LIMITS.reportBytes`, parse it with the same spec, reject invalid input with 400 and record validated reports with the server time and authenticated account. Keep reporting opt-in. The device includes a user agent and viewport. Explicit notes and queued reports can persist locally. Never put secrets, raw paths or identifiers into detail tokens, stack symbols or build labels. The token filter checks shape, not sensitivity.

## Testing

Run `describeReportStoreConformance` from `./testing` against each store. `memoryReportStore` from `./testing/report-store` groups by account and signature. The fake environment records sends and exposes a controllable clock.

## Lessons

Record only reduced frames and fixed error codes. Match known messages locally. A hidden tab suspends probes. Run markers are distinct, so a second open tab does not erase the first tab's heartbeat.
