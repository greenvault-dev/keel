import { fakeClock } from "@keel-kit/base/testing/clock";
import { vitestApi } from "@keel-kit/contract-kit/vitest";
import { createFormatter } from "../src/index.ts";
import { fixedFormatter } from "../src/testing/formatter.ts";
import { describeFormatterConformance } from "../src/testing.ts";

describeFormatterConformance(
  () => (locale, nowMs, o) => createFormatter(locale, fakeClock({ now: nowMs }), o),
  vitestApi,
  { label: "createFormatter" },
);

describeFormatterConformance(() => fixedFormatter, vitestApi, { label: "fixedFormatter" });
