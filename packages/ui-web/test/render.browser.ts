// oxlint-disable-next-line import/no-unassigned-import -- measure the shipped cascade
import "../src/styles.css";
import { vitestApi } from "@keel-kit/contract-kit/vitest";
import { createFormatter } from "@keel-kit/copy";
import { createHarnessFakes, describeRendererConformance } from "@keel-kit/ui-conformance";
import { SAMPLE_REGISTRY as registry } from "@keel-kit/ui-contracts/specimens";
import { harnessThemes as themes, webHarness } from "../src/testing/harness.ts";

describeRendererConformance(() => webHarness({ themes, registry }), vitestApi, {
  themes: themes.themes,
  registry,
  formatter: createFormatter("en", createHarnessFakes().clock),
});
