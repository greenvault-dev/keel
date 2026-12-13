// Snapshots of a folder: every path with its kind, and file bodies, never following a link.
import { lstatSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

/** Every path under dir, sorted, with `/` after folders and `@` after links; [] when dir is missing. */
export function listTree(dir: string): string[] {
  const out: string[] = [];
  const walk = (abs: string, rel: string): void => {
    let names: string[];
    try {
      names = readdirSync(abs);
    } catch {
      return;
    }
    for (const name of names) {
      const path = rel === "" ? name : `${rel}/${name}`;
      const stat = lstatSync(join(abs, name));
      if (stat.isSymbolicLink()) out.push(`${path}@`);
      else if (stat.isDirectory()) {
        out.push(`${path}/`);
        walk(join(abs, name), path);
      } else out.push(path);
    }
  };
  walk(dir, "");
  return out.toSorted();
}

export const read = (path: string): string => readFileSync(path, "utf8");
