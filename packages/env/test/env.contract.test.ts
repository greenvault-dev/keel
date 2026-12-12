import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { vitestApi } from "@keel-kit/contract-kit/vitest";
import { processEnvSource } from "../src/node.ts";
import { fakeEnvSource } from "../src/testing/env-source.ts";
import { describeEnvContractConformance, describeEnvSourceConformance } from "../src/testing.ts";
import { appEnv, baseEnv, mailEnv, validEnv } from "./fixtures/app-env.ts";

describeEnvContractConformance(() => appEnv, vitestApi, {
  label: "merged app contract",
  validEnv: { ...validEnv.base, ...validEnv.mail("APP_MAIL_") },
});
describeEnvContractConformance(() => baseEnv, vitestApi, {
  label: "app contract",
  validEnv: validEnv.base,
});
describeEnvContractConformance(() => mailEnv("MAIL_"), vitestApi, {
  label: "fragment",
  validEnv: validEnv.mail("MAIL_"),
});

describeEnvSourceConformance(
  () => (fixture) => ({ source: fakeEnvSource(fixture.env, fixture.files), path: (name) => name }),
  vitestApi,
  { label: "fakeEnvSource" },
);

describeEnvSourceConformance(
  () => (fixture) => {
    const dir = mkdtempSync(join(tmpdir(), "keel-env-source-"));
    mkdirSync(join(dir, "files"));
    for (const [name, content] of Object.entries(fixture.files))
      writeFileSync(join(dir, "files", name), content);
    const before = Object.entries(fixture.env).map(([k]) => [k, process.env[k]] as const);
    Object.assign(process.env, fixture.env);
    const source = processEnvSource();
    return {
      source,
      path: (name) => join(dir, "files", name),
      close() {
        for (const [k, v] of before) {
          if (v === undefined) delete process.env[k];
          else process.env[k] = v;
        }
        rmSync(dir, { recursive: true, force: true });
      },
    };
  },
  vitestApi,
  { label: "processEnvSource" },
);
