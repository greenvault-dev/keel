// Reading a package tarball. guards reads tarballs for its leak scan but does not export its reader; until it
// does, this narrow workaround lets the system `tar` unpack into a private temp folder that is removed again.
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { err, ok, type Result } from "@keel-kit/result";
import { type ToolkitCheckFailure, ToolkitCheckFailures } from "./failures.ts";

/** The files of a package tarball, by path inside its top folder (`package/`), '/' separated. */
export type TarballFiles = ReadonlyMap<string, Uint8Array>;

function walk(abs: string, rel: string, out: Map<string, Uint8Array>): void {
  for (const entry of readdirSync(abs, { withFileTypes: true })) {
    const path = rel === "" ? entry.name : `${rel}/${entry.name}`;
    if (entry.isDirectory()) walk(join(abs, entry.name), path, out);
    else if (entry.isFile()) out.set(path, readFileSync(join(abs, entry.name)));
  }
}

/** Unpacks a gzipped tarball, given as a path or as its bytes, and strips its top folder. */
export function readTarball(
  source: string | Uint8Array,
  label: string,
): Result<TarballFiles, ToolkitCheckFailure> {
  const scratch = mkdtempSync(join(tmpdir(), "toolkit-check-tgz-"));
  try {
    const file = typeof source === "string" ? source : join(scratch, "in.tgz");
    if (typeof source !== "string") writeFileSync(file, source);
    const out = join(scratch, "out");
    mkdirSync(out);
    try {
      execFileSync("tar", ["-xzf", file, "-C", out], { stdio: "ignore" });
    } catch {
      return err(
        ToolkitCheckFailures.make("unreadable", `cannot unpack ${label}`, {
          path: label,
          reason: "not a gzipped tarball",
        }),
      );
    }
    const files = new Map<string, Uint8Array>();
    for (const top of readdirSync(out, { withFileTypes: true }))
      if (top.isDirectory()) walk(join(out, top.name), "", files);
    return ok(files);
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}
