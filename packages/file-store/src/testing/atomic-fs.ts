// The crash-injection fake of the AtomicFs seam: it fails one step the way the platform does.
import { type AtomicFs, nodeAtomicFs } from "../atomic.ts";

export const FAULT_STEPS = ["write", "chmod", "rename"] as const;
export type FaultStep = (typeof FAULT_STEPS)[number];

export interface FaultyFsOptions {
  /** The step that fails on every call. */
  failAt: FaultStep;
  /** The fs the other steps go to. Default nodeAtomicFs. */
  base?: AtomicFs;
}

/** An I/O error shaped like the one node:fs throws. */
function ioError(syscall: string, path: string): Error {
  return Object.assign(new Error(`EIO: i/o error, ${syscall} '${path}'`), {
    errno: -5,
    code: "EIO",
    syscall,
    path,
  });
}

function half(d: string | Uint8Array): string | Uint8Array {
  return typeof d === "string" ? d.slice(0, d.length >> 1) : d.subarray(0, d.length >> 1);
}

/**
 * An AtomicFs that fails failAt with EIO and passes everything else to base. A failing write is a
 * torn one: it creates the file with half the data before it throws, as a crash mid-write would.
 */
export function faultyFs(o: FaultyFsOptions): AtomicFs {
  const base = o.base ?? nodeAtomicFs;
  return {
    async writeFile(p, d, mode, fsync) {
      if (o.failAt !== "write") return base.writeFile(p, d, mode, fsync);
      await base.writeFile(p, half(d), mode, false);
      throw ioError("write", p);
    },
    async chmod(p, m) {
      if (o.failAt === "chmod") throw ioError("chmod", p);
      return base.chmod(p, m);
    },
    async rename(a, b) {
      if (o.failAt === "rename") throw ioError("rename", a);
      return base.rename(a, b);
    },
    unlink: (p) => base.unlink(p),
    mkdir: (d, m) => base.mkdir(d, m),
    stat: (p) => base.stat(p),
  };
}
