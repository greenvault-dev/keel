// Holder records: which sessions on this machine hold a shared resource, so a resource another session
// still holds survives this session's stop. One 0600 file per (type, id, session) under
// <stateDir>/holders, so adding and dropping never read-modify-write a shared file. The last drop of a
// resource removes its folder, so a long-lived state directory does not fill with empty ones.
import { readdirSync, readFileSync, rmdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { type Clock, errorCode, systemClock } from "@keel-kit/base";
import { keySegment } from "@keel-kit/base/paths";
import { systemProbe } from "@keel-kit/file-lock";
import { writeFileAtomic } from "@keel-kit/file-store";
import { invariant } from "@keel-kit/result";
import { z } from "zod";

/** One session's hold on a resource: `pid` is the process whose death ends the hold. */
export interface HolderRecord {
  session: string;
  pid: number;
  since: number;
}

export interface Holders<T extends string> {
  /** Records session as a holder of (t, id); a second add replaces the first. */
  add(t: T, id: string, h: { session: string; pid: number }): Promise<void>;
  /** Removes session's hold, and the resource's folder once no hold is left; nothing when it has none. */
  drop(t: T, id: string, session: string): Promise<void>;
  /**
   * The other sessions that hold (t, id) now. A hold whose pid is dead does not count; a holder file that
   * cannot be read counts, under its file name, so an unknown hold is never mistaken for none.
   */
  others(t: T, id: string, session: string): Promise<string[]>;
}

export interface HoldersOptions {
  /** Default: file-lock's systemProbe().isAlive. */
  readonly isAlive?: (pid: number) => boolean;
  readonly clock?: Pick<Clock, "now">;
}

/** How often add writes a hold whose folder a concurrent drop removed. */
const ADD_TRIES = 3;

const holderSchema = z.object({ session: z.string(), pid: z.number(), since: z.number() });

/** The holder store under `<stateDir>/holders`. stateDir is absolute. */
export function createHolders<T extends string>(stateDir: string, o?: HoldersOptions): Holders<T> {
  invariant(stateDir.startsWith("/"), "the holder store needs an absolute stateDir");
  const isAlive = o?.isAlive ?? systemProbe().isAlive;
  const clock = o?.clock ?? systemClock();
  const dirOf = (t: string, id: string): string =>
    join(stateDir, "holders", keySegment(t), keySegment(id));
  const fileOf = (t: string, id: string, session: string): string =>
    join(dirOf(t, id), `${keySegment(session)}.json`);
  return {
    async add(t, id, h) {
      const record: HolderRecord = { session: h.session, pid: h.pid, since: clock.now() };
      // A drop by another session may remove the empty folder between this write's mkdir and its
      // rename; the folder is then made again.
      let wrote = await writeFileAtomic(fileOf(t, id, h.session), JSON.stringify(record));
      for (let i = 1; !wrote.ok && i < ADD_TRIES; i++) {
        wrote = await writeFileAtomic(fileOf(t, id, h.session), JSON.stringify(record));
      }
      if (!wrote.ok)
        throw new Error(`cannot record the hold on ${t} ${id}`, { cause: wrote.error });
    },
    async drop(t, id, session) {
      rmSync(fileOf(t, id, session), { force: true });
      // rmdir removes only an empty folder, so a hold another session holds, or adds now, stays.
      for (const dir of [dirOf(t, id), join(stateDir, "holders", keySegment(t))]) {
        try {
          rmdirSync(dir);
        } catch {
          break;
        }
      }
      await Promise.resolve();
    },
    async others(t, id, session) {
      const own = `${keySegment(session)}.json`;
      let names: string[];
      try {
        names = readdirSync(dirOf(t, id));
      } catch (e) {
        if (errorCode(e) === "ENOENT") return [];
        throw e;
      }
      const found: string[] = [];
      for (const name of names.toSorted()) {
        if (name === own || !name.endsWith(".json")) continue;
        let holder: HolderRecord | undefined;
        try {
          const parsed = holderSchema.safeParse(
            JSON.parse(readFileSync(join(dirOf(t, id), name), "utf8")),
          );
          holder = parsed.success ? parsed.data : undefined;
        } catch (e) {
          if (errorCode(e) === "ENOENT") continue;
        }
        if (holder === undefined) found.push(name.slice(0, -".json".length));
        else if (holder.session !== session && isAlive(holder.pid)) found.push(holder.session);
      }
      await Promise.resolve();
      return found;
    },
  };
}
