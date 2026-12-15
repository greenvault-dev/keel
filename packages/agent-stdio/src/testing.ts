import { systemClock } from "@keel-kit/base";
import { type Contract, defineContract, runContract, type TestApi } from "@keel-kit/contract-kit";
import { type Spawner, type SpawnRequest, stopChild, wrapSpawner } from "./index.ts";

function request(source: string): SpawnRequest {
  return { command: process.execPath, args: ["-e", source], cwd: process.cwd(), env: {} };
}
export const spawnerContract: Contract<Spawner> = defineContract<Spawner>("spawner", [
  {
    name: "async wrap, fd data followed by EOF, one exit",
    async run(inner, ctx) {
      const wrapped = wrapSpawner(inner, async (r) => {
        await Promise.resolve();
        return { ...r, extraFds: [{ fd: 4, data: "value" }] };
      });
      const child = await wrapped.spawn(
        request('process.stdout.write(require("node:fs").readFileSync(4))'),
      );
      let text = "",
        count = 0;
      child.stdout.onData((chunk) => {
        text += chunk;
      });
      const code = await new Promise<number | null>((resolve) =>
        child.onExit((n) => {
          count++;
          resolve(n);
        }),
      );
      ctx.equal([text, code, count], ["value", 0, 1]);
    },
  },
  {
    name: "group stop reaches a grandchild",
    async run(spawner, ctx) {
      const child = await spawner.spawn(
        request(`
 const sub=require("node:child_process").spawn(process.execPath,["-e","setInterval(()=>{},1000)"],{stdio:"ignore"})
 process.on("SIGTERM",()=>{});sub.on("exit",()=>process.exit(0))
 process.stdout.write(String(sub.pid)+"\\n")`),
      );
      const stop = () => stopChild(child, { graceMs: 100, clock: systemClock });
      ctx.onCleanup(stop);
      const pid = await new Promise<number>((resolve) =>
        child.stdout.onData((text) => resolve(Number(text))),
      );
      await stop();
      let alive = true;
      try {
        process.kill(pid, 0);
      } catch {
        alive = false;
      }
      ctx.equal(alive, false);
    },
  },
  {
    name: "writing to a closed pipe reports onGone",
    async run(spawner, ctx) {
      const child = await spawner.spawn(
        request('require("node:fs").closeSync(0);console.log("ready");setInterval(()=>{},1000)'),
      );
      ctx.onCleanup(() => stopChild(child, { graceMs: 100, clock: systemClock }));
      await new Promise<void>((resolve) => child.stdout.onData(() => resolve()));
      const gone = new Promise<Error>((resolve) => child.onGone(resolve));
      child.stdin.write("data");
      ctx.equal((await gone) instanceof Error, true);
    },
  },
]);
export function describeSpawnerConformance(
  make: () => Spawner | Promise<Spawner>,
  api: TestApi,
): void {
  runContract(spawnerContract, make, api);
}
