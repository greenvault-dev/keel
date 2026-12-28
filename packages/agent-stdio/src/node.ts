import { mkdtemp, readdir, readFile, rm, stat, symlink } from "node:fs/promises";
import { resolve as absolutePath, join } from "node:path";
import type { Readable } from "node:stream";
import { type Clock, errorCode, systemClock } from "@keel-kit/base";
import { ensurePrivateDir, keySegment } from "@keel-kit/base/paths";
import { DRAIN_MS, killGroup, spawnGroup } from "@keel-kit/proc";
import { invariant } from "@keel-kit/result";
import { z } from "zod";
import type { ChildFs, ConfigDirs, Spawner, TextSource } from "./index.ts";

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
      // A stream write returning false has still queued the complete chunk.
      // Report failure only on a closed pipe. Asynchronous failures use onGone.
      stdin: {
        write(text) {
          if (!stdin.writable) return false;
          stdin.write(text);
          return true;
        },
        end() {
          stdin.end();
        },
      },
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
try{
 console.log(JSON.stringify({value:op==="list"?fs.readdirSync(file).map(name=>({name,mtimeMs:fs.statSync(path.join(file,name)).mtimeMs})):fs.readFileSync(file,"utf8")}))
}catch(e){
 if(op==="read"&&e.code==="ENOENT")console.log('{"value":null}')
 else console.log(JSON.stringify({code:String(e.code)}))
}`;
const answer = z.union([z.object({ code: z.string() }), z.object({ value: z.json() })]);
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
          const said = answer.parse(JSON.parse(text));
          // The code tells a missing folder from one that cannot be read, as a local read does.
          if ("code" in said)
            reject(Object.assign(new Error("file probe failed"), { code: said.code }));
          else resolve(said.value);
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

/** One disposable config per launch. Only the transcript tree outlives the process. */
export function linkedConfigDirs(o: {
  root: string;
  sessionsStore: string;
  home: string;
  link: string;
}): ConfigDirs {
  const sessionsStore = absolutePath(o.sessionsStore);
  invariant(/^[a-z][a-z0-9-]*$/u.test(o.link), "Invalid config link");
  return {
    sessionsStore,
    resolveHome: () => o.home,
    async fresh(key) {
      for (const folder of [absolutePath(o.root), sessionsStore]) {
        const result = ensurePrivateDir(folder);
        invariant(result.ok, "Cannot secure session directory");
      }
      const path = await mkdtemp(join(absolutePath(o.root), keySegment(key) + "-"));
      const remove = () => rm(path, { recursive: true, force: true });
      try {
        await symlink(sessionsStore, join(path, o.link), "dir");
        return { path, remove };
      } catch (e) {
        await remove();
        throw e;
      }
    },
  };
}
