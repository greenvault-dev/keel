import type { Json } from "@keel-kit/base";
import { vitestApi } from "@keel-kit/contract-kit/vitest";
import { memoryLogFeed } from "../src/testing/log-feed.ts";
import { memoryLogStore, memoryWakeups } from "../src/testing/log-store.ts";
import {
  applyToStore,
  describeHubConformance,
  describeLogFeedConformance,
  describeLogReaderConformance,
  describeLogStoreConformance,
} from "../src/testing.ts";
import type { TypedBody } from "../src/types.ts";

describeLogStoreConformance(() => (cfg) => memoryLogStore<TypedBody>(cfg), vitestApi, {
  label: "memoryLogStore",
});

describeLogReaderConformance(
  () => (cfg) => {
    const store = memoryLogStore<TypedBody>(cfg);
    return { reader: store, apply: (scope, step) => applyToStore(store, scope, step) };
  },
  vitestApi,
  { label: "memoryLogStore" },
);

describeHubConformance(
  () => (cfg) => {
    const wakeups = memoryWakeups();
    let lost = false;
    const store = memoryLogStore<TypedBody>({
      ...cfg,
      notify: (scope, seq) => {
        if (!lost) wakeups.wake(scope, seq);
      },
    });
    return {
      store,
      wakeups,
      async remoteWrite(scope, w, o) {
        lost = o?.lost === true;
        try {
          return await store.write(scope, w);
        } finally {
          lost = false;
        }
      },
      async reconnect() {
        wakeups.reconnect();
      },
      // Wakes are delivered synchronously at the write.
      async settle() {},
    };
  },
  vitestApi,
  { label: "memoryLogStore and memoryWakeups" },
);

describeLogFeedConformance(
  () => {
    const feed = memoryLogFeed<Json>();
    return {
      feed,
      push: async (rows) => feed.push(rows),
      reset: async (mode) => feed.reset(mode),
      phase: async (p) => feed.phase(p),
    };
  },
  vitestApi,
  { label: "memoryLogFeed" },
);
