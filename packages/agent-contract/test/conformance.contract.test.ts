// Every contract of the package against the package's own fakes.
import { vitestApi } from "@keel-kit/contract-kit/vitest";
import { ROLE_SPECS, scriptedBackendFactory } from "../src/testing/backend.ts";
import { fakeModelStepMeter } from "../src/testing/model-step-meter.ts";
import {
  describeBackendConformance,
  describeMcpClientFactoryConformance,
  describeMessagesClientConformance,
  describeModelStepMeterConformance,
  type ModelStepMeterSubject,
} from "../src/testing.ts";
import { mcpSubject, PROFILES, recordedFactory, STEER } from "./support.ts";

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

// A backend that steers may hold a message until the running step is over.
describeBackendConformance(
  () => scriptedBackendFactory({ capabilities: STEER, readsBetweenSteps: true }),
  vitestApi,
  { label: "createScriptedBackend, steer between steps", capabilities: STEER },
);

// A backend without mintHandle and fork owes no minted handle or fork spec: its factory may hand those
// excused roles the plain spec, and the general refusal cases build their own.
for (const reported of [true, false]) {
  const scripted = scriptedBackendFactory({ capabilities: STEER });
  describeBackendConformance(
    () => async (role) => {
      const s = await scripted(role);
      return role === "mint_handle" || role === "fork" ? { ...s, spec: ROLE_SPECS.plain_turn } : s;
    },
    vitestApi,
    {
      label: `createScriptedBackend, steer, plain specs for excused roles${reported ? "" : ", excusals at run time"}`,
      ...(reported ? { capabilities: STEER } : {}),
    },
  );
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
