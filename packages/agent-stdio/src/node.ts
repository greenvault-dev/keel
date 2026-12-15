import { readdir, readFile, stat } from "node:fs/promises";
import { join } from "node:path";
import type { Readable } from "node:stream";
import { type Clock, errorCode, systemClock } from "@keel-kit/base";
import { DRAIN_MS, killGroup, spawnGroup } from "@keel-kit/proc";
import { invariant } from "@keel-kit/result";
import { z } from "zod";
import type { ChildFs, Spawner, TextSource } from "./index.ts";

function source(pipe: Readable): TextSource {
  pipe.setEncoding("utf8");
  return {
    onData(cb) {
      pipe.on("data", cb);
      return () => {
        pipe.off("data", cb);
      };
    },
  };
}

// Exit can precede the last data event. Bound draining because a descendant can
// inherit the pipe and keep it open beyond the leader's lifetime.
function drain(pipe: Readable): Promise<void> {
  if (pipe.closed || pipe.readableEnded) return Promise.resolve();
  return new Promise((resolve) => {
    function done(): void {
      cancel();
      pipe.off("close", done);
      pipe.off("end", done);
      resolve();
    }
    const cancel = systemClock.setTimeout(done, DRAIN_MS);
    pipe.once("end", done);
    pipe.once("close", done);
    pipe.resume();
  });
}
export const nodeSpawner: Spawner = {
  spawn(r) {
    const started = spawnGroup(r.command, [...r.args], {
      cwd: r.cwd,
      env: r.env,
      extraFds: r.extraFds ?? [],
    });
    if (!started.ok)
      return Promise.reject(new Error(started.error.message, { cause: started.error }));
    const child = started.value;
    const { stdin, stdout, stderr, pid } = child;
    invariant(stdin && stdout && stderr, "spawnGroup must return pipes");
    const listeners = new Set<(e: Error) => void>();
    let failure: Error | undefined;
    function gone(e: Error): void {
      if (failure) return;
      failure = e;
      for (const cb of listeners) cb(e);
    }
    child.onError(gone);
    for (const stream of [stdin, stdout, stderr]) stream.on("error", gone);
    const exited = child.exited.then(async (exit) => {
      await Promise.all([drain(stdout), drain(stderr)]);
      return exit;
    });
    return Promise.resolve({
      pid,
      stdin,
      stdout: source(stdout),
      stderr: source(stderr),
      onGone(cb) {
        if (failure) cb(failure);
        else listeners.add(cb);
      },
      onExit(cb) {
        void exited.then(({ code, signal }) => cb(code, signal));
      },
      kill(signal = "SIGTERM") {
        child.signal(signal);
      },
      async stopGroup(o) {
        await killGroup(child.pgid, o);
      },
    });
  },
};
export const nodeChildFs: ChildFs = {
  async readText(path) {
    try {
      return await readFile(path, "utf8");
    } catch (e) {
      if (errorCode(e) === "ENOENT") return undefined;
      throw e;
    }
  },
  async list(dir) {
    return Promise.all(
      (await readdir(dir)).map(async (name) => ({
        name,
        mtimeMs: (await stat(join(dir, name))).mtimeMs,
      })),
    );
  },
};

// The path is data even when it starts with '-' or contains shell syntax.
const probe = `
const fs=require("node:fs"),path=require("node:path")
const [op,file]=process.argv.slice(1)
if(op==="list"){
 console.log(JSON.stringify(fs.readdirSync(file).map(name=>({name,mtimeMs:fs.statSync(path.join(file,name)).mtimeMs}))))
}else{
 try { console.log(JSON.stringify(fs.readFileSync(file,"utf8"))) }
 catch(e){if(e.code!=="ENOENT")throw e;console.log("null")}
}`;
const listing = z.array(z.object({ name: z.string(), mtimeMs: z.number() }));
export function spawnerChildFs(
  spawner: Spawner,
  { clock, timeoutMs }: { clock: Clock; timeoutMs: number },
): ChildFs {
  async function query(op: string, path: string): Promise<unknown> {
    const child = await spawner.spawn({
      command: process.execPath,
      args: ["-e", probe, "--", op, path],
      cwd: process.cwd(),
      env: {},
    });
    return new Promise((resolve, reject) => {
      let text = "";
      const cancel = clock.setTimeout(() => {
        child.kill("SIGKILL");
        reject(new Error("file probe timed out"));
      }, timeoutMs);
      child.stdout.onData((chunk) => {
        text += chunk;
      });
      child.stderr.onData(() => {});
      child.onGone((e) => {
        cancel();
        reject(e);
      });
      child.onExit((code) => {
        cancel();
        if (code !== 0) {
          reject(new Error("file probe failed"));
          return;
        }
        try {
          resolve(JSON.parse(text));
        } catch (e) {
          reject(e);
        }
      });
      child.stdin.end();
    });
  }
  return {
    async readText(path) {
      return (
        z
          .string()
          .nullable()
          .parse(await query("read", path)) ?? undefined
      );
    },
    async list(dir) {
      return listing.parse(await query("list", dir));
    },
  };
}
