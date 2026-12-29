import { defineConfig } from "vitest/config";

// keel-source resolves workspace packages to their TypeScript sources. Setting
// ssr.resolve.conditions replaces Vite's defaults, so they are listed after it.
export default defineConfig({
  ssr: {
    resolve: { conditions: ["keel-source", "module", "node", "development|production"] },
  },
  test: {
    // Room for tests that start processes on a busy machine; Vitest's 5 s cut healthy ones off.
    testTimeout: 30_000,
    hookTimeout: 30_000,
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
      // Database projects: one per package, each with its own globalSetup (a pg-test harness with the
      // package's prefix and migrations). KEEL_PG_TEST_URL names a local server; without it the setup starts
      // a container from the pinned image. A project whose files are not selected starts nothing.
      ...[
        "pg-test",
        "event-log-postgres",
        "auth",
        "auth-passkey",
        "auth-pairing",
        "jobs-postgres",
      ].map((name) => ({
        extends: true,
        // Vitest loads a globalSetup file in its own `__vitest__` environment, not in ssr, so the source
        // condition is switched on there as well.
        environments: {
          __vitest__: {
            resolve: { conditions: ["keel-source", "module", "node", "development|production"] },
          },
        },
        test: {
          name,
          include: [`packages/${name}/test/**/*.db.test.ts`],
          exclude: ["**/node_modules/**", "**/fixtures/**"],
          globalSetup: [`packages/${name}/test/global-setup.ts`],
        },
      })),
    ],
  },
});
