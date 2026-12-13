// Small assertions the contracts share. Not exported from any subpath. No contract-kit import, so the fakes
// may use these files too.

/** A contract case failed: the message says what the implementation did wrong. */
export class ConformanceError extends Error {
  override readonly name = "ConformanceError" as const;
}

export function check(condition: boolean, message: string): asserts condition {
  if (!condition) throw new ConformanceError(message);
}

/** Runs fn and fails the case when it throws synchronously or its promise rejects. */
export async function settles<T>(label: string, fn: () => T | Promise<T>): Promise<T> {
  let value: T | Promise<T>;
  try {
    value = fn();
  } catch (e) {
    throw new ConformanceError(`${label} threw: ${String(e)}`);
  }
  try {
    return await value;
  } catch (e) {
    throw new ConformanceError(`${label} rejected: ${String(e)}`);
  }
}

export const show = (v: unknown): string => {
  try {
    return JSON.stringify(v) ?? String(v);
  } catch {
    return String(v);
  }
};
