// Every contract of the package against the package's own fakes.
import { vitestApi } from "@keel-kit/contract-kit/vitest";
import { scriptedBackendFactory } from "../src/testing/backend.ts";
import { fakeModelStepMeter } from "../src/testing/model-step-meter.ts";
import {
  describeBackendConformance,
  describeMcpClientFactoryConformance,
  describeMessagesClientConformance,
  describeModelStepMeterConformance,
  type ModelStepMeterSubject,
} from "../src/testing.ts";
import { mcpSubject, PROFILES, recordedFactory } from "./support.ts";

for (const [label, capabilities] of Object.entries(PROFILES)) {
  // Excused roles reported as skipped; the general cases still hold the backend to its refusals.
  describeBackendConformance(() => scriptedBackendFactory({ capabilities }), vitestApi, {
    label: `createScriptedBackend, ${label}`,
    capabilities,
  });
  // Not reported as skipped: every excused role runs its run-time branch.
  describeBackendConformance(() => scriptedBackendFactory({ capabilities }), vitestApi, {
    label: `createScriptedBackend, ${label}, excusals at run time`,
  });
}

describeMessagesClientConformance(() => recordedFactory, vitestApi, {
  label: "recordedMessagesClient",
});

describeMcpClientFactoryConformance(mcpSubject, vitestApi, { label: "fakeMcpClientFactory" });

describeModelStepMeterConformance(
  (): ModelStepMeterSubject => {
    const meter = fakeModelStepMeter();
    return {
      meter,
      exhaust: () => meter.refuse(),
      spent: () =>
        meter.steps.reduce(
          (n, x) => n + (x.usage?.inputTokens ?? 0) + (x.usage?.outputTokens ?? 0),
          0,
        ),
    };
  },
  vitestApi,
  { label: "fakeModelStepMeter" },
);
