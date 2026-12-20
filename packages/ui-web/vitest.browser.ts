import { playwright } from "@vitest/browser-playwright";
import { defineConfig } from "vitest/config";
// oxlint-disable-next-line import/no-default-export -- Vite configuration entry
export default defineConfig({
  resolve: {
    conditions: ["keel-source", "browser", "module", "development|production"],
    dedupe: ["react", "react-dom"],
  },
  test: {
    include: [
      "test/*.browser.ts",
      "../app-shell/test/*.browser.ts",
      "../chat-ui/test/*.browser.ts",
      "../report-ui/test/*.browser.ts",
    ],
    browser: {
      screenshotFailures: false,
      enabled: true,
      headless: true,
      provider: playwright(),
      commands: {
        async previewRequests({ page }, path: string) {
          return (await page.requests()).filter((r) => new URL(r.url()).pathname === path).length;
        },
      },
      instances: [{ browser: "chromium" }, { browser: "webkit" }],
    },
  },
});
