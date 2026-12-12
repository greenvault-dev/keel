// WORKAROUND: the error for bugs belongs to @keel-kit/result (`./invariant`), which the package map does
// not yet list as a dependency of jobs. Until it does, this module throws an error that result's
// `isInvariantError` recognises: the same name and the same registry mark. Replace both functions with
// imports from "@keel-kit/result/invariant" once the edge exists.

const invariantMark: unique symbol = Symbol.for("result.InvariantError");

/** Throws an InvariantError, as result defines it, when the condition fails. Only for bugs. */
export function invariant(condition: unknown, message: string): asserts condition {
  if (condition) return;
  const error = new Error(message);
  error.name = "InvariantError";
  Object.defineProperty(error, invariantMark, { value: true });
  throw error;
}
