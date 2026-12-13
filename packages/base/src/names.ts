// Names and relative paths that may be joined to a folder: the rules every package checks a file name or an
// archive member against. Neutral: string rules only, no file system.
import { invariant } from "@keel-kit/result";

const PLAIN = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;

/**
 * Whether `name` is a plain file name: one segment of letters, digits, '.', '-' and '_', starting with a
 * letter or digit, at most `maxLength` characters (default 64). For a name a person types and sees, such as
 * a session name; a key from data goes through keySegment (`./paths`) instead.
 */
export function isPlainName(name: string, o?: { readonly maxLength?: number }): boolean {
  const maxLength = o?.maxLength ?? 64;
  invariant(Number.isSafeInteger(maxLength) && maxLength >= 1, "isPlainName needs maxLength >= 1");
  return name.length <= maxLength && PLAIN.test(name);
}

/** Why a '/' separated path could leave the folder it is joined to. */
export type UnsafePathReason = "nul" | "backslash" | "absolute" | "parent";

/**
 * The reason a '/' separated path is unsafe to join to a folder, or undefined: a NUL, a backslash, a leading
 * '/' or drive prefix (`C:`), or a `..` segment. Empty and `.` segments are not judged here. Internal: the
 * shared rule of isSafeRelativePath and the tar reader's member paths.
 */
export function unsafePathReason(path: string): UnsafePathReason | undefined {
  if (path.includes("\0")) return "nul";
  if (path.includes("\\")) return "backslash";
  if (path.startsWith("/") || /^[A-Za-z]:/.test(path)) return "absolute";
  if (path.split("/").includes("..")) return "parent";
  return undefined;
}

/**
 * Whether `path` is a relative path that cannot leave the folder it is joined to, written in one form: '/'
 * separated, no empty, `.` or `..` segment, no backslash, NUL or drive prefix (`C:`), not empty.
 */
export function isSafeRelativePath(path: string): boolean {
  return (
    path !== "" &&
    unsafePathReason(path) === undefined &&
    path.split("/").every((s) => s !== "" && s !== ".")
  );
}
