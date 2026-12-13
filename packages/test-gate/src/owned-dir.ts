// A check base's ensurePrivateDir does not make yet: that an existing folder is a real directory owned by
// this user, not a symbolic link and not another user's folder. Kept here, in one module, until
// ensurePrivateDir refuses both itself; then useSweptTmp calls ensurePrivateDir alone.
import { lstatSync, type Stats } from "node:fs";

/** Why an existing folder is not this user's own: a symbolic link, or a folder another user owns. */
export type NotOwned = "symlink" | "foreign_owner";

/**
 * undefined when path is absent or cannot be read (ensurePrivateDir reports that), is not a folder
 * (ensurePrivateDir reports that too), or is a folder this user owns.
 */
export function notOwned(path: string): NotOwned | undefined {
  let stat: Stats;
  try {
    stat = lstatSync(path);
  } catch {
    return undefined;
  }
  if (stat.isSymbolicLink()) return "symlink";
  const uid = process.getuid?.();
  if (stat.isDirectory() && uid !== undefined && stat.uid !== uid) return "foreign_owner";
  return undefined;
}
