// Worker sizing, the CI timeouts and the defaults a Vitest config takes.
import { memoryLogger } from "@keel-kit/log/testing/logger";
import { expect, it } from "vitest";
import { GATE_ENV, pickWorkers, type WorkerInputs } from "../src/index.ts";
import {
  CI_TIMEOUT_MS,
  ciTimeouts,
  gateDefaults,
  LOCAL_TIMEOUT_MS,
  resolveWorkers,
} from "../src/vitest.ts";

it.each<[string, WorkerInputs, number]>([
  ["a gated run takes idle cores up to cpus - 1", { cpus: 10, load1: 0, gated: true }, 9],
  ["an ungated run stops at half the cores", { cpus: 10, load1: 0, gated: false }, 5],
  ["the load is rounded down below .5", { cpus: 10, load1: 3.4, gated: true }, 7],
  ["the load is rounded up from .5", { cpus: 10, load1: 3.6, gated: true }, 6],
  ["an ungated run under light load keeps half", { cpus: 10, load1: 3.6, gated: false }, 5],
  ["an ungated run under load takes the idle cores", { cpus: 10, load1: 7, gated: false }, 3],
  ["a gated run never drops below half the cores", { cpus: 10, load1: 9, gated: true }, 5],
  ["a gated run under heavy load keeps half", { cpus: 8, load1: 120, gated: true }, 4],
  ["an ungated run never drops below 2", { cpus: 10, load1: 120, gated: false }, 2],
  ["a gated run on two cores takes one", { cpus: 2, load1: 0, gated: true }, 1],
  ["a gated run on one core takes one", { cpus: 1, load1: 0, gated: true }, 1],
  ["an ungated run on one core still takes 2", { cpus: 1, load1: 0, gated: false }, 2],
  ["a broken cpu count counts as one core", { cpus: Number.NaN, load1: 0, gated: true }, 1],
  ["a broken load counts as idle", { cpus: 4, load1: Number.NaN, gated: true }, 3],
])("pickWorkers: %s", (_name, inputs, workers) => {
  expect(pickWorkers(inputs)).toBe(workers);
});

const machine = { cpus: 10, load1: 2 };

it.each<[string, Record<string, string | undefined>, string[], number | undefined, string]>([
  ["the gate flag picks gated sizing", { [GATE_ENV]: "1" }, [], 8, "load"],
  ["no flag picks ungated sizing", {}, [], 5, "load"],
  ["a flag other than 1 is ungated", { [GATE_ENV]: "0" }, [], 5, "load"],
  ["--maxWorkers 3 wins", {}, ["--maxWorkers", "3"], undefined, "flag"],
  ["--maxWorkers=3 wins", {}, ["--maxWorkers=3"], undefined, "flag"],
  ["--max-workers=3 wins", {}, ["--max-workers=3"], undefined, "flag"],
  ["--max-workers 3 wins", {}, ["--max-workers", "3"], undefined, "flag"],
  ["VITEST_MAX_WORKERS wins", { VITEST_MAX_WORKERS: "4" }, [], undefined, "env"],
  ["an empty VITEST_MAX_WORKERS does not", { VITEST_MAX_WORKERS: "" }, [], 5, "load"],
])("resolveWorkers: %s", (_name, env, argv, workers, by) => {
  const logger = memoryLogger();
  expect(resolveWorkers({ env, argv, logger, ...machine })).toBe(workers);
  expect(logger.lines).toHaveLength(1);
  expect(logger.lines[0]).toMatchObject({ event: "test_gate_workers", by });
});

it.each<[string, Record<string, string | undefined>, boolean]>([
  ["unset", {}, false],
  ["empty", { CI: "" }, false],
  ["false", { CI: "false" }, false],
  ["FALSE", { CI: "FALSE" }, false],
  ["0", { CI: "0" }, false],
  ["true", { CI: "true" }, true],
  ["1", { CI: "1" }, true],
])("ciTimeouts with CI %s", (_name, env, ci) => {
  expect(ciTimeouts(env)).toEqual(
    ci ? { testTimeout: CI_TIMEOUT_MS, hookTimeout: CI_TIMEOUT_MS } : {},
  );
});

it("CI gets more headroom than Vitest's local default", () => {
  expect(CI_TIMEOUT_MS).toBeGreaterThan(LOCAL_TIMEOUT_MS);
});

it.each<[string, Record<string, string>, string[], object]>([
  ["locally it sets only the workers", {}, [], { maxWorkers: 5 }],
  [
    "on CI it adds the timeouts",
    { CI: "true", [GATE_ENV]: "1" },
    [],
    { maxWorkers: 8, testTimeout: CI_TIMEOUT_MS, hookTimeout: CI_TIMEOUT_MS },
  ],
  ["a --maxWorkers flag leaves the key out", {}, ["--maxWorkers=2"], {}],
])("gateDefaults: %s", (_name, env, argv, expected) => {
  expect(gateDefaults({ env, argv, ...machine })).toStrictEqual(expected);
});
