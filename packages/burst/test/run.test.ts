// runBurst against the fake provider, with a local bash standing in for ssh: the command's exit code comes
// back and the machine is deleted on every way out.
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { type Clock, sleep, systemClock, systemRandom } from "@keel-kit/base";
import { vitestApi } from "@keel-kit/contract-kit/vitest";
import { boundedExec } from "@keel-kit/proc";
import { tempDir } from "@keel-kit/test-gate/vitest";
import { expect, it } from "vitest";
import {
  type BurstDeps,
  BurstFailures,
  type BurstOptions,
  buildImage,
  machineExpiry,
  machineName,
  runBurst,
  sweep,
} from "../src/index.ts";
import { describeProviderConformance, type FakeProvider, fakeProvider } from "../src/testing.ts";

/** The real clock with every wait shortened a thousandfold, long ones (a machine's life) aside. */
const quick: Clock = {
  now: () => systemClock.now(),
  setTimeout: (fn, ms) => systemClock.setTimeout(fn, ms <= 5000 ? ms / 1000 : ms),
};

interface Harness {
  readonly provider: FakeProvider;
  readonly deps: BurstDeps;
  readonly options: BurstOptions;
  readonly home: string;
  readonly lines: string[];
  readonly abort: AbortController;
}

function harness(command: BurstOptions["command"], bootPolls = 0): Harness {
  const cwd = tempDir("keel-burst-run-");
  const git = (...args: string[]): void => {
    execFileSync("git", ["-c", "user.name=a", "-c", "user.email=a@localhost", ...args], { cwd });
  };
  git("init", "-q", "-b", "main");
  writeFileSync(join(cwd, "file.txt"), "hello\n");
  git("add", "-A");
  git("commit", "-qm", "first");
  const home = tempDir("keel-burst-home-");
  const provider = fakeProvider({ bootPolls });
  const lines: string[] = [];
  const abort = new AbortController();
  const env = { PATH: process.env["PATH"] ?? "", HOME: home };
  return {
    provider,
    home,
    lines,
    abort,
    options: { size: "s", image: "i", lifeMs: 3_600_000, cwd, command, setup: "" },
    deps: {
      provider,
      clock: quick,
      random: systemRandom,
      dir: tempDir("keel-burst-dir-"),
      exec: boundedExec({ clock: systemClock, env }),
      env,
      signal: abort.signal,
      say: (line) => lines.push(line),
      remote: (_machine, script) => ({ cmd: "bash", args: ["-c", script] }),
    },
  };
}

it("runs the command on the files after the setup, returns its code and deletes the machine", async () => {
  const h = harness(
    ["bash", "-c", 'cat file.txt made > "$HOME/out"; echo "$KEEL_BURST" >> "$HOME/out"; exit 7'],
    2,
  );
  const r = await runBurst({ ...h.options, setup: "echo made > made" }, h.deps);
  expect(r).toEqual({ ok: true, value: 7 });
  expect(readFileSync(join(h.home, "out"), "utf8")).toBe("hello\nmade\n1\n");
  expect(h.provider.created).toHaveLength(1);
  expect(h.provider.created[0]?.publicKey).toMatch(/^ssh-ed25519 /);
  expect(h.provider.machines.size).toBe(0);
});

it("stops before the command when the setup fails, and deletes the machine", async () => {
  const h = harness(["touch", "ran"]);
  const r = await runBurst({ ...h.options, setup: "exit 3" }, h.deps);
  expect(r).toMatchObject({ ok: false, error: { kind: "step_failed", step: "setup" } });
  expect(h.provider.machines.size).toBe(0);
});

it("deletes the machine when creating it failed halfway", async () => {
  const h = harness(["true"]);
  h.provider.fail("create", BurstFailures.make("provider", "no answer"));
  expect(await runBurst(h.options, h.deps)).toMatchObject({
    ok: false,
    error: { kind: "provider" },
  });
  expect(h.provider.machines.size).toBe(0);
});

it("waits out a few failed answers, for the start and for the deletion", async () => {
  const h = harness(["true"], 1);
  h.provider.fail("get", BurstFailures.make("provider", "no answer"), 3);
  h.provider.fail("destroy", BurstFailures.make("provider", "no answer"), 3);
  expect(await runBurst(h.options, h.deps)).toEqual({ ok: true, value: 0 });
  expect(h.provider.machines.size).toBe(0);
  expect(h.lines.join("\n")).not.toContain("WARNING");
});

it("says so when the machine cannot be deleted", async () => {
  const h = harness(["true"]);
  h.provider.fail("destroy", BurstFailures.make("provider", "no answer"), 9);
  await runBurst(h.options, h.deps);
  expect(h.lines.join("\n")).toContain("is NOT deleted");
  expect(h.lines.join("\n")).not.toContain("machine deleted");
});

/** Resolves once the command runs, so a stop after it meets a running command. */
async function commandRuns(h: Harness): Promise<void> {
  while (!existsSync(join(h.home, "runs"))) await sleep(20, { clock: systemClock });
}
const LONG: BurstOptions["command"] = [
  "bash",
  "-c",
  'touch "$HOME/runs"; sleep 60; touch "$HOME/ended"',
];

it("stops the command and deletes the machine on an abort", async () => {
  const h = harness(LONG);
  const going = runBurst(h.options, h.deps);
  await commandRuns(h);
  expect(h.provider.machines.size).toBe(1);
  h.abort.abort();
  expect(await going).toMatchObject({ ok: false, error: { kind: "aborted" } });
  expect([h.provider.machines.size, existsSync(join(h.home, "ended"))]).toEqual([0, false]);
});

it("stops the command and deletes the machine when its time is over", async () => {
  const h = harness(LONG);
  let over: (() => void) | undefined;
  const life: Clock = {
    ...quick,
    setTimeout: (fn, ms) => {
      if (ms !== h.options.lifeMs) return quick.setTimeout(fn, ms);
      over = fn;
      return () => {};
    },
  };
  const going = runBurst(h.options, { ...h.deps, clock: life });
  await commandRuns(h);
  over?.();
  expect(await going).toMatchObject({ ok: false, error: { kind: "expired" } });
  expect(h.provider.machines.size).toBe(0);
});

it("deletes expired burst machines only", async () => {
  const provider = fakeProvider();
  const now = 1_800_000_000_000;
  const old = machineName(now - 1000, systemRandom);
  const live = machineName(now + 60_000, systemRandom);
  for (const name of [old, live, "somebody-elses"])
    await provider.create({ name, size: "s", image: "i", publicKey: "k" });
  expect(await sweep(provider, { now: () => now })).toEqual({ ok: true, value: [old] });
  expect([...provider.machines.keys()]).toEqual([live, "somebody-elses"]);
  expect(machineExpiry(live)).toBe(now + 60_000);
});

it("does not save an image when its script fails, and deletes the machine", async () => {
  const h = harness(["true"]);
  const script = join(h.home, "script");
  writeFileSync(script, "exit 4\n");
  const r = await buildImage(
    { size: "s", image: "i", lifeMs: 3_600_000, name: "n", script },
    h.deps,
  );
  expect(r).toMatchObject({ ok: false, error: { kind: "step_failed", step: "image" } });
  expect([h.provider.images.size, h.provider.machines.size]).toEqual([0, 0]);
});

describeProviderConformance(
  () => ({
    provider: fakeProvider({ bootPolls: 1 }),
    spec: { name: "one", size: "s", image: "i", publicKey: "k" },
    pause: async () => Promise.resolve(),
  }),
  vitestApi,
  { label: "fake" },
);
