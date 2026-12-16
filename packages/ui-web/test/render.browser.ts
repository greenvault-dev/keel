// oxlint-disable-next-line import/no-unassigned-import -- measure the shipped cascade
import "../src/styles.css";
import { vitestApi } from "@keel-kit/contract-kit/vitest";
import { createFormatter } from "@keel-kit/copy";
import { createHarnessFakes, describeRendererConformance } from "@keel-kit/ui-conformance";
import { SAMPLE_REGISTRY as registry } from "@keel-kit/ui-contracts/specimens";
import { expect, it } from "vitest";
import { page } from "vitest/browser";
import { harnessThemes as themes, webHarness } from "../src/testing/harness.ts";

describeRendererConformance(() => webHarness({ themes, registry }), vitestApi, {
  themes: themes.themes,
  registry,
  formatter: createFormatter("en", createHarnessFakes().clock),
});

it("keeps the active draft focused until a send click completes", async () => {
  const fakes = createHarnessFakes();
  const view = await webHarness({ themes, registry }).render(
    "composer",
    {
      label: { data: "Draft" },
      value: "First tap",
      onChange() {},
      onSend() {},
      onFocusChange() {},
    },
    {
      ...fakes,
      form: "phone",
      mode: "light",
      pointer: "coarse",
      themeId: "paper",
      formatter: createFormatter("en", fakes.clock),
    },
  );
  try {
    const field = page.getByRole("textbox", { name: "Draft" });
    const button = page.getByRole("button", { name: "Send" });
    await field.click();
    expect(view.focused()).toBe("draft");
    await button.click();
    expect(view.focused()).toBe("draft");
    expect(view.events().filter((e) => e.name === "send")).toEqual([
      { name: "send", payload: "First tap" },
    ]);
    expect(view.events().some((e) => e.name === "focus-change" && e.payload === false)).toBe(false);
  } finally {
    view.unmount();
  }
});
