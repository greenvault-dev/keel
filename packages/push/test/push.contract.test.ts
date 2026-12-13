import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fakeClock } from "@keel-kit/base/testing/clock";
import { vitestApi } from "@keel-kit/contract-kit/vitest";
import { afterAll } from "vitest";
import { nodeKeyFile, webPushTransport } from "../src/server.ts";
import { memoryKeyFile } from "../src/testing/key-file.ts";
import { memoryPresence } from "../src/testing/presence.ts";
import { memoryPushJobStore } from "../src/testing/push-job-store.ts";
import { fakePushTransport } from "../src/testing/push-transport.ts";
import { memorySubscriptionStore } from "../src/testing/subscription-store.ts";
import { fakeWebPushLib } from "../src/testing/web-push-lib.ts";
import {
  describeKeyFileConformance,
  describePresenceConformance,
  describePushJobStoreConformance,
  describePushTransportConformance,
  describeSubscriptionStoreConformance,
} from "../src/testing.ts";
import { vapid } from "./helpers.ts";

describeSubscriptionStoreConformance(() => memorySubscriptionStore(), vitestApi, {
  label: "memorySubscriptionStore",
});

describePresenceConformance(
  () => {
    const clock = fakeClock({ now: 1_000_000 });
    const windowMs = 45_000;
    return {
      presence: memoryPresence({ clock, windowMs }),
      windowMs,
      advance: (ms) => clock.advance(ms),
    };
  },
  vitestApi,
  { label: "memoryPresence" },
);

describePushTransportConformance(
  () => {
    const transport = fakePushTransport();
    return {
      transport,
      answer: (a) => transport.answer(a),
      sends: () => transport.sends.length,
    };
  },
  vitestApi,
  { label: "fakePushTransport" },
);

describePushTransportConformance(
  () => {
    const lib = fakeWebPushLib();
    return {
      transport: webPushTransport(vapid(), { lib, clock: fakeClock() }),
      answer: (a) => lib.answer(a),
      sends: () => lib.calls.length,
    };
  },
  vitestApi,
  { label: "webPushTransport" },
);

describePushJobStoreConformance(
  () => {
    const clock = fakeClock({ now: 1_000_000 });
    const jobs = memoryPushJobStore({ clock });
    return {
      jobs,
      add: (j) => jobs.add(j),
      now: () => clock.now(),
      advance: (ms) => clock.advance(ms),
    };
  },
  vitestApi,
  { label: "memoryPushJobStore" },
);

describeKeyFileConformance(() => ({ fs: memoryKeyFile(), path: (n) => `/keys/${n}` }), vitestApi, {
  label: "memoryKeyFile",
});

const dirs: string[] = [];
afterAll(() => {
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
});

describeKeyFileConformance(
  () => {
    const dir = mkdtempSync(join(tmpdir(), "push-key-file-"));
    dirs.push(dir);
    return { fs: nodeKeyFile(), path: (n) => join(dir, n) };
  },
  vitestApi,
  { label: "nodeKeyFile" },
);
