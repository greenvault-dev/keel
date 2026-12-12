// Reading the code a platform error carries, such as Node's "ENOENT" or a driver's SQLSTATE. Neutral: it
// looks only at the thrown value, never at a platform type.

/**
 * The string `code` of a thrown value, when it has one: a Node system error's `"ENOENT"` or `"EACCES"`, for
 * example. Anything else (no object, no `code`, a code that is not a string) gives undefined. Reads the
 * property once and never throws.
 */
export function errorCode(thrown: unknown): string | undefined {
  if ((typeof thrown !== "object" && typeof thrown !== "function") || thrown === null) {
    return undefined;
  }
  try {
    const code: unknown = Reflect.get(thrown, "code");
    return typeof code === "string" ? code : undefined;
  } catch {
    return undefined;
  }
}
