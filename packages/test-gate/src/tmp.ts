// Where useSweptTmp points the temp folder by default. Internal and pure, so the choice is table-tested.
import { basename, join } from "node:path";

/**
 * The longest swept folder chosen by default. macOS allows 104 bytes for a unix socket path; this leaves
 * 44 for a Vitest temp folder (21 characters) or a mkdtemp folder and a socket name below it.
 */
export const TMP_DIR_MAX_BYTES = 60;

/**
 * The fallback folder's name under the system temp folder: one per user, so no user can take or plant
 * another user's folder. Without a uid (not POSIX) the name carries none. Short, so that it fits below a
 * stock macOS temp folder (`/var/folders/xx/<30 characters>/T`, 48 bytes) within TMP_DIR_MAX_BYTES.
 */
export function fallbackName(uid: number | undefined): string {
  return uid === undefined ? "ktg" : `ktg-${uid}`;
}

function byteLength(s: string): number {
  return new TextEncoder().encode(s).length;
}

/**
 * own (`<cache>/test-gate/tmp`) when it fits TMP_DIR_MAX_BYTES; else `<sys>/ktg-<uid>` when that
 * fits, or sys itself when it already is that folder (a process that inherited an earlier choice); else own.
 */
export function chooseTmpDir(own: string, sys: string, uid: number | undefined): string {
  if (byteLength(own) <= TMP_DIR_MAX_BYTES) return own;
  const name = fallbackName(uid);
  const fallback = basename(sys) === name ? sys : join(sys, name);
  return byteLength(fallback) <= TMP_DIR_MAX_BYTES ? fallback : own;
}
