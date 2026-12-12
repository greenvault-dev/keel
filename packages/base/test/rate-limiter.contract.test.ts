import { vitestApi } from "@keel-kit/contract-kit/vitest";
import { memoryRateLimiter } from "../src/index.ts";
import { fakeClock } from "../src/testing/clock.ts";
import { type FakeRateLimiter, fakeRateLimiter } from "../src/testing/rate-limiter.ts";
import { describeRateLimiterConformance } from "../src/testing.ts";

describeRateLimiterConformance(
  () => {
    const clock = fakeClock({ now: 1_700_000_000_000 });
    return {
      create: (full) =>
        memoryRateLimiter({
          maxKeys: full?.maxKeys ?? 1_000,
          whenFull: full?.whenFull ?? "deny",
          clock,
        }),
      pass: (ms: number) => clock.advance(ms),
    };
  },
  vitestApi,
  { label: "memory" },
);

describeRateLimiterConformance(
  () => {
    let current: FakeRateLimiter | undefined;
    return {
      create: (full) => {
        current = fakeRateLimiter(full);
        return current;
      },
      pass: async (ms: number) => current?.clock.advance(ms),
    };
  },
  vitestApi,
  { label: "fake" },
);
