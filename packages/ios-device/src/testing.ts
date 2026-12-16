import {
  type Contract,
  defineContract,
  type RunOptions,
  runContract,
  type TestApi,
} from "@keel-kit/contract-kit";
import type { GuiLauncher } from "./build.ts";
import type { Runner, StartRunner } from "./runner.ts";
export interface RunnerSubject {
  runner: Runner;
  start: StartRunner;
  setReady(): void;
  events: string[];
}
export const runnerContract: Contract<RunnerSubject> = defineContract<RunnerSubject>("runner", [
  {
    name: "shutdown through endpoint, owned process and verification",
    async run(s, c) {
      const r = await s.runner.start(s.start);
      c.equal(r.ok && r.value.adopted, false, "owned");
      c.equal(r.ok, true, "started");
      c.equal((await s.runner.stop(s.start)).ok, true, "shutdown");
      c.equal(s.events.slice(-3), ["endpoint", "kill", "verify"], "verified shutdown");
    },
  },
  {
    name: "adopted runners survive handback",
    async run(s, c) {
      s.setReady();
      const r = await s.runner.start(s.start);
      c.equal(r.ok && r.value.adopted, true, "adoption reported");
      await s.runner.stop(s.start);
      c.equal(s.events.includes("endpoint") || s.events.includes("kill"), false, "kept");
    },
  },
]);
export const describeRunnerConformance = (
  make: () => RunnerSubject | Promise<RunnerSubject>,
  api: TestApi,
  o?: RunOptions,
): void => runContract(runnerContract, make, api, o);

/** The subject runs the harmless Node probe or supplies the same two lines from a fixture. */
export const guiLauncherContract: Contract<GuiLauncher> = defineContract<GuiLauncher>(
  "gui-launcher",
  [
    {
      name: "passes each line to the observer and honors an early abort",
      async run(gui, c) {
        const lines: string[] = [];
        const r = await gui.run(
          process.execPath,
          ["-e", "console.log('first');console.log('second');setTimeout(()=>{},10000)"],
          {
            timeoutMs: 3000,
            onLine(line) {
              lines.push(line);
              return "abort";
            },
          },
        );
        c.equal(lines, ["first"], "no callbacks after abort");
        c.equal(r.ok && r.value.code !== 0, true, "aborted");
      },
    },
  ],
);
export const describeGuiLauncherConformance = (
  make: () => GuiLauncher | Promise<GuiLauncher>,
  api: TestApi,
  o?: RunOptions,
): void => runContract(guiLauncherContract, make, api, o);
