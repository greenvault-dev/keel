// The neutral half of the scratch policy: artifact names and the inside-scratch test on POSIX paths.
// The Node half (resolving the directory, symlinks) is in ./node.
import { isPlainName } from "@keel-kit/base";
import { err, ok, type Result } from "@keel-kit/result";
import { type DriveFailure, DriveFailures } from "./failures.ts";

/** The longest artifact name, as the caller gives it. */
const ARTIFACT_NAME_MAX = 100;
const EXT = /^[A-Za-z0-9]{1,10}$/;

/**
 * The path of an artifact named `name` with extension `ext` (no dot) inside `scratch`. A name is one
 * segment of letters, digits, dot, dash and underscore, starting with a letter or digit, at most 100
 * characters; anything else, `../x` and `a/b` included, is USAGE, because an output outside scratch is
 * refused and there is no escape flag. The extension is 1 to 10 letters and digits, else USAGE as well.
 * A name that already ends in `.ext` (in any case) keeps it instead of gaining a second one, so
 * `after-login.png` stays `after-login.png`.
 */
export function artifactPath(
  scratch: string,
  name: string,
  ext: string,
): Result<string, DriveFailure> {
  if (!isPlainName(name, { maxLength: ARTIFACT_NAME_MAX }) || name.includes("..")) {
    return err(
      DriveFailures.make("USAGE", `artifact name "${name}" is not a plain file name`, {
        hint: "use letters, digits, '.', '-' and '_'; artifacts are always written inside scratch",
      }),
    );
  }
  if (!EXT.test(ext)) {
    return err(
      DriveFailures.make("USAGE", `artifact extension "${ext}" is not a plain extension`, {
        hint: "use 1 to 10 letters and digits, without the dot, such as png or zip",
      }),
    );
  }
  const base = scratch.endsWith("/") ? scratch.slice(0, -1) : scratch;
  const file = name.toLowerCase().endsWith(`.${ext.toLowerCase()}`) ? name : `${name}.${ext}`;
  return ok(`${base}/${file}`);
}

/** Collapses `.`, `..` and repeated slashes of an absolute POSIX path; undefined for a relative one. */
export function normalizePosix(path: string): string | undefined {
  if (!path.startsWith("/")) return undefined;
  const out: string[] = [];
  for (const part of path.split("/")) {
    if (part === "" || part === ".") continue;
    if (part === "..") out.pop();
    else out.push(part);
  }
  return `/${out.join("/")}`;
}

/** Whether `path` lies strictly inside `dir`, by their written form (symlinks are ./node's concern). */
export function isInsideDir(path: string, dir: string): boolean {
  const p = normalizePosix(path);
  const d = normalizePosix(dir);
  if (p === undefined || d === undefined || p === d) return false;
  return p.startsWith(d === "/" ? "/" : `${d}/`);
}
