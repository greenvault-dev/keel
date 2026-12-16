import { type FakeClock, fakeClock } from "@keel-kit/base/testing/clock";
import { memoryStorage } from "@keel-kit/device/testing/key-value-storage";
import type { ClientReport, HealthEnv } from "../index.ts";
export function fakeHealthEnv(): HealthEnv & { clock: FakeClock; reports: ClientReport[] } {
  const reports: ClientReport[] = [];
  return {
    clock: fakeClock(),
    reports,
    storage: memoryStorage(),
    send: async (r) => {
      reports.push(r);
      return 200;
    },
    build: () => null,
    backoff: { baseMs: 30000, maxMs: 1800000, jitter: "none" },
    device: () => ({
      ua: "test",
      viewportW: 390,
      viewportH: 740,
      dpr: 2,
      form: "phone",
      standalone: false,
      reducedMotion: false,
    }),
  };
}
