// RuntimeMode and Secret: the two env types other packages import.

export const RUNTIME_MODES = ["development", "test", "production"] as const;
export type RuntimeMode = (typeof RUNTIME_MODES)[number];

export const SECRET_TEXT = "[secret]";

/**
 * A value that is never written by accident. `reveal()` is the only way to the value: `JSON.stringify`,
 * `String`, a template string and Node's `util.inspect` all give `"[secret]"`. The value sits in a private
 * field, so spreading or walking the object finds nothing either.
 */
export class Secret<T = string> {
  readonly #value: T;

  constructor(v: T) {
    this.#value = v;
  }

  /** The value itself. Call it where the value is used, never to log or serialise it. */
  reveal(): T {
    return this.#value;
  }

  toString(): "[secret]" {
    return SECRET_TEXT;
  }

  toJSON(): "[secret]" {
    return SECRET_TEXT;
  }

  static {
    // Node's util.inspect looks this registry symbol up on every value, so no Node import is needed to
    // answer it. Defined here rather than as a method because a computed method name has no declaration
    // form under isolatedDeclarations.
    Object.defineProperty(Secret.prototype, Symbol.for("nodejs.util.inspect.custom"), {
      value: (): string => SECRET_TEXT,
    });
  }
}
