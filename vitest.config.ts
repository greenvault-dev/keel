import { defineConfig } from "vitest/config";

// keel-source resolves workspace packages to their TypeScript sources. Setting
// ssr.resolve.conditions replaces Vite's defaults, so they are listed after it.
export default defineConfig({
  ssr: {
    resolve: { conditions: ["keel-source", "module", "node", "development|production"] },
  },
  test: {
    projects: [
      {
        extends: true,
        test: {
          name: "unit",
          include: ["packages/*/test/**/*.test.ts", "tools/*/test/**/*.test.ts"],
          exclude: [
            "**/*.contract.test.ts",
            "**/*.db.test.ts",
            "**/node_modules/**",
            "**/fixtures/**",
          ],
        },
      },
      {
        extends: true,
        test: {
          name: "contract",
          include: ["packages/*/test/**/*.contract.test.ts", "tools/*/test/**/*.contract.test.ts"],
          // Node 22.18 and 26 ship the platform EventSource only behind this flag; base's EventSource
          // contract runs against it.
          execArgv: ["--experimental-eventsource"],
          exclude: ["**/node_modules/**", "**/fixtures/**"],
        },
      },
    ],
  },
});
