// The only redaction in keel. Platform-neutral: strings, plain values, URLs and headers.
// Order is fixed: exact values first (longest first), then credential shapes, and redaction always
// runs before truncation, because a cut can split a secret into pieces nothing matches.

/** What a secret is replaced with. */
export const REDACTED = "[redacted]";

/**
 * Shapes of credentials that are redacted even when the process does not know the value: a pasted key,
 * a printed config. Each pattern matches only the secret itself; a name and separator stay readable.
 * The patterns carry no `g` flag, so they hold no `lastIndex` state.
 */
export const CREDENTIAL_SHAPES: readonly { name: string; pattern: RegExp }[] = Object.freeze([
  { name: "bearer", pattern: /\bBearer\s+[A-Za-z0-9._~+/=-]{8,}/i },
  { name: "jwt", pattern: /\beyJ[A-Za-z0-9_-]{5,}\.[A-Za-z0-9_-]{5,}\.[A-Za-z0-9_-]+/ },
  { name: "github-token", pattern: /\bgh[pousr]_[A-Za-z0-9]{20,}/ },
  { name: "github-fine-grained-token", pattern: /\bgithub_pat_[A-Za-z0-9_]{22,}/ },
  { name: "npm-token", pattern: /\bnpm_[A-Za-z0-9]{36}/ },
  { name: "slack-token", pattern: /\bxox[abprs]-[A-Za-z0-9-]{10,}/ },
  // No letter or digit before `sk-`, so a key glued on with `_` (`key_sk-...`) is still caught.
  { name: "sk-key", pattern: /(?<![A-Za-z0-9])sk-[A-Za-z0-9_-]{16,}/ },
  { name: "aws-access-key-id", pattern: /\bAKIA[0-9A-Z]{16}\b/ },
  {
    // `name=value` or `"name": "value"` where the name ends in an api key, access key, private key,
    // secret key, token, secret or password (`accessToken`, `DB_PASSWORD`), and the value has at least
    // 12 characters.
    name: "secret-assignment",
    pattern:
      /(?<=\b[A-Za-z0-9_-]*(?:api[_-]?key|access[_-]?key|private[_-]?key|secret[_-]?key|token|secret|password|passwd)["']?\s*[:=]\s*["']?)[^\s"'&,;]{12,}/i,
  },
]);

/** Field names whose string or object values are replaced whole, wherever they appear. */
const SECRET_NAME =
  /(?:password|passwd|secret|token|api[_-]?key|access[_-]?key|private[_-]?key|secret[_-]?key|authorization|cookie|credentials?)$/i;
/** `pass` alone counts only as its own part of a name (`pass`, `db_pass`, `dbPass`), never `bypass`. */
const PASS_NAME = /(?:^|[_.-])pass$/i;
const PASS_HUMP = /[a-z0-9]P(?:ass|ASS)$/;

interface NameRule {
  test(name: string): boolean;
}

const DEFAULT_KEYS: NameRule = {
  test: (name) => SECRET_NAME.test(name) || PASS_NAME.test(name) || PASS_HUMP.test(name),
};

/**
 * Whether a field name says its value is a secret under the default rule (`password`, `db_pass`, `apiKey`,
 * `accessToken`, `authorization`, `cookie`, `credentials`), as createRedactor's value() reads it without
 * `keys`. For callers that hide a named value outside a record, such as a command-line flag.
 */
export function isSecretName(name: string): boolean {
  return DEFAULT_KEYS.test(name);
}

/** Header names whose values are always replaced, besides any name the key rule matches. */
const SECRET_HEADERS: ReadonlySet<string> = new Set([
  "cookie",
  "set-cookie",
  "authorization",
  "proxy-authorization",
]);

/** serializeError caps, applied after redaction. */
const MAX_MESSAGE = 2000;
const MAX_STACK = 8000;

/** How deep value() walks; anything nested deeper is written as DEPTH. */
const MAX_DEPTH = 100;
const DEPTH = "[depth]";
const CIRCULAR = "[circular]";
/** What a value whose read throws is written as. */
export const UNREADABLE = "[unreadable]";

/** How many causes below the outermost error serializeError follows. */
const MAX_CAUSE_DEPTH = 5;
/** How many entries of an AggregateError's `errors` are written. */
const MAX_AGGREGATE = 10;
/** How many nested errors (causes and aggregate entries) one outermost error writes in all. */
const MAX_NESTED = 25;

/** A nested error that is not written out: one already being written, or one past the limits. */
export type ErrorMarker = typeof CIRCULAR | typeof DEPTH;

/** The plain, redacted form serializeError gives anything thrown. */
export interface SerializedError {
  type: string;
  message: string;
  code?: string;
  stack?: string;
  /** The error's `cause`, serialised the same way. */
  cause?: SerializedError | ErrorMarker;
  /** The first ten entries of an AggregateError's `errors`, serialised the same way. */
  errors?: Array<SerializedError | ErrorMarker>;
}

export interface Redactor {
  /** The text with every exact value and every credential shape replaced by REDACTED. */
  text(s: string): string;
  /**
   * A redacted copy of a value, in a form JSON writes without loss: strings through `text`, a field
   * whose name matches the key rule replaced whole, field names through `text`, errors through
   * serializeError, values with `toJSON` through their JSON form. Finite numbers, booleans and null
   * stay (-0 becomes 0); a bigint, NaN or an infinity becomes its decimal string; a symbol its
   * description string; a function "[function]". A field whose value is undefined is left out and an
   * undefined array entry becomes null. A Headers object becomes a record as from redactHeaders, a
   * Map a record of its entries (keys as strings, the key rule applied), a Set an array, a boxed
   * primitive its value, a RegExp its source string, and any other object without own fields its
   * type name in brackets ("[WeakMap]"). A cycle becomes "[circular]", nesting past 100 levels
   * "[depth]" and a field whose read throws "[unreadable]". It never throws. The input is not changed.
   */
  value(v: unknown): unknown;
}

const GLOBAL_SHAPES: readonly RegExp[] = CREDENTIAL_SHAPES.map(
  (s) => new RegExp(s.pattern.source, `${s.pattern.flags}g`),
);

/**
 * Exact values first (longest first), then credential shapes; redaction runs before truncation.
 * `exact` is read on every call, so values loaded later are covered. `keys` replaces the default
 * rule for secret field names.
 */
export function createRedactor(o?: { exact?: () => readonly string[]; keys?: RegExp }): Redactor {
  const exact = o?.exact;
  // Without `g` or `y`, `test` keeps no lastIndex between field names.
  const keys: NameRule =
    o?.keys === undefined
      ? DEFAULT_KEYS
      : new RegExp(o.keys.source, o.keys.flags.replace(/[gy]/g, ""));

  const text = (s: string): string => {
    let out = s;
    if (exact !== undefined) {
      const values = exact()
        .filter((v) => v !== "")
        .toSorted((a, b) => b.length - a.length);
      for (const v of values) out = out.split(v).join(REDACTED);
    }
    for (const pattern of GLOBAL_SHAPES) out = out.replace(pattern, REDACTED);
    return out;
  };

  /** One record field: the key rule first, then the value walked; undefined leaves the field out. */
  const field = (
    out: Record<string, unknown>,
    key: string,
    read: () => unknown,
    seen: WeakSet<object>,
    depth: number,
  ): void => {
    let redacted: unknown;
    try {
      const inner = read();
      redacted =
        keys.test(key) &&
        (typeof inner === "string" || (typeof inner === "object" && inner !== null))
          ? REDACTED
          : walk(inner, seen, depth + 1);
    } catch {
      redacted = UNREADABLE;
    }
    if (redacted === undefined) return;
    // defineProperty, so an own `__proto__` key stays a field instead of setting the prototype.
    Object.defineProperty(out, text(key), {
      value: redacted,
      enumerable: true,
      writable: true,
      configurable: true,
    });
  };

  const walk = (v: unknown, seen: WeakSet<object>, depth: number): unknown => {
    if (typeof v !== "object" || v === null) return scalar(v, text);
    if (seen.has(v)) return CIRCULAR;
    if (depth >= MAX_DEPTH) return DEPTH;
    seen.add(v);
    try {
      if (isErrorLike(v)) return serializeNested(v, redactor);
      if (Array.isArray(v)) return v.map((item) => walk(item, seen, depth + 1) ?? null);
      const toJSON = (v as { toJSON?: unknown }).toJSON;
      if (typeof toJSON === "function") return walk(toJSON.call(v), seen, depth + 1);
      if (isHeaders(v))
        return headerRecord(
          Headers.prototype.entries.call(v),
          (lower) => keys.test(lower),
          text,
          text,
        );
      const out: Record<string, unknown> = {};
      if (isMap(v)) {
        for (const [k, inner] of Map.prototype.entries.call(v))
          field(out, safeString(k), () => inner, seen, depth);
        return out;
      }
      if (isSet(v))
        return Array.from(
          Set.prototype.values.call(v),
          (item) => walk(item, seen, depth + 1) ?? null,
        );
      const boxed = unbox(v);
      if (boxed !== NOT_BOXED) return scalar(boxed, text);
      if (v instanceof RegExp) return text(String(v));
      const own = Object.keys(v);
      if (own.length === 0) return emptyObject(v, text);
      for (const key of own) field(out, key, () => Reflect.get(v, key), seen, depth);
      return out;
    } catch {
      return UNREADABLE;
    } finally {
      seen.delete(v);
    }
  };

  const redactor: Redactor = Object.freeze({
    text,
    value: (v: unknown): unknown => walk(v, new WeakSet(), 0),
  });
  return redactor;
}

const shapesOnly: Redactor = createRedactor();

/**
 * Scheme, host and path only: no userinfo, query or fragment, and credential shapes in the path are
 * redacted. A URL without an authority (`mailto:`, `data:`) keeps its form; a relative or protocol-relative
 * URL is cut at its query and loses any userinfo.
 */
export function redactUrl(url: string): string {
  let reduced: string;
  try {
    const u = new URL(url);
    u.username = "";
    u.password = "";
    u.search = "";
    u.hash = "";
    reduced = u.href;
  } catch {
    // Relative, protocol-relative or malformed: cut at the query or fragment and drop everything up to
    // the last `@` of the authority, so a password containing `@` goes too.
    reduced = (url.split(/[?#]/)[0] ?? "").replace(
      /^(\s*(?:[A-Za-z][A-Za-z0-9+.-]*:)?\/\/)[^/]*@/,
      "$1",
    );
  }
  return shapesOnly.text(reduced);
}

/**
 * The headers as a plain record. Cookie, Set-Cookie, Authorization, Proxy-Authorization and every
 * token-like name are replaced whole; other values go through the credential shapes. A Headers object
 * yields lower-case names; a record keeps its names.
 */
export function redactHeaders(h: Headers | Record<string, string>): Record<string, string> {
  const entries: Iterable<[string, string]> = isHeaders(h)
    ? Headers.prototype.entries.call(h)
    : Object.entries(h);
  return headerRecord(
    entries,
    (lower) => DEFAULT_KEYS.test(lower),
    (name) => name,
    (s) => shapesOnly.text(s),
  );
}

/**
 * Header entries as a record: a credential header or a name the key rule matches replaced whole,
 * other values through `value`. Shared by redactHeaders and value(), so both write a header alike.
 */
function headerRecord(
  entries: Iterable<[string, string]>,
  secretName: (lower: string) => boolean,
  name: (s: string) => string,
  value: (s: string) => string,
): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [n, v] of entries) {
    const lower = n.toLowerCase();
    Object.defineProperty(out, name(n), {
      value: SECRET_HEADERS.has(lower) || secretName(lower) ? REDACTED : value(v),
      enumerable: true,
      writable: true,
      configurable: true,
    });
  }
  return out;
}

/** A primitive in the form JSON writes without loss; strings and symbol descriptions through `text`. */
function scalar(v: unknown, text: (s: string) => string): unknown {
  switch (typeof v) {
    case "string":
      return text(v);
    case "number":
      if (Number.isFinite(v)) return Object.is(v, -0) ? 0 : v;
      return String(v);
    case "bigint":
      return v.toString();
    case "symbol":
      return text(v.toString());
    case "function":
      return "[function]";
    default:
      return v;
  }
}

// Map, Set and Headers are recognised by brand, not instanceof, so one from another realm (a `vm`
// context, an iframe) is written the same way. A brand method throws on anything without the slot.

function isMap(v: object): v is Map<unknown, unknown> {
  try {
    Map.prototype.has.call(v, undefined);
    return true;
  } catch {
    return false;
  }
}

function isSet(v: object): v is Set<unknown> {
  try {
    Set.prototype.has.call(v, undefined);
    return true;
  } catch {
    return false;
  }
}

function isHeaders(v: object): v is Headers {
  if (typeof Headers === "undefined") return false;
  try {
    Headers.prototype.has.call(v, "x");
    return true;
  } catch {
    return false;
  }
}

const NOT_BOXED: unique symbol = Symbol("not boxed");

/** The primitive inside a boxed primitive (`new Number(5)`), checked by brand so it works across realms. */
function unbox(v: object): unknown {
  const tag = Object.prototype.toString.call(v);
  try {
    switch (tag) {
      case "[object Number]":
        return Number.prototype.valueOf.call(v);
      case "[object String]":
        return String.prototype.valueOf.call(v);
      case "[object Boolean]":
        return Boolean.prototype.valueOf.call(v);
      case "[object BigInt]":
        return BigInt.prototype.valueOf.call(v);
      case "[object Symbol]":
        return Symbol.prototype.valueOf.call(v);
      default:
        return NOT_BOXED;
    }
  } catch {
    // A spoofed Symbol.toStringTag on an object that is no boxed primitive.
    return NOT_BOXED;
  }
}

/** An object with no own fields: `{}` when plain, otherwise its type name in brackets. */
function emptyObject(v: object, text: (s: string) => string): unknown {
  const proto: unknown = Object.getPrototypeOf(v);
  if (proto === null || proto === Object.prototype) return {};
  let tag = Object.prototype.toString.call(v).slice(8, -1);
  if (tag === "Object") {
    const ctor = readSafe(v, "constructor", undefined);
    const ctorName = typeof ctor === "function" ? readSafe(ctor, "name", "") : "";
    tag = typeof ctorName === "string" && ctorName !== "" ? ctorName : "Object";
  }
  return text(`[${tag}]`);
}

function isErrorLike(v: object): v is { name?: unknown; message: string } {
  try {
    return (
      v instanceof Error ||
      (typeof (v as { message?: unknown }).message === "string" &&
        typeof (v as { stack?: unknown }).stack === "string")
    );
  } catch {
    return false;
  }
}

/** Reads one property; a read that throws gives `fallback`. */
function readSafe(v: object, key: string, fallback: unknown): unknown {
  try {
    return Reflect.get(v, key);
  } catch {
    return fallback;
  }
}

function safeString(v: unknown): string {
  try {
    return String(v);
  } catch {
    return UNREADABLE;
  }
}

function cap(s: string, max: number): string {
  return s.length > max ? `${s.slice(0, max)}…` : s;
}

/** The errors serializeError is writing, outermost first; a log call is synchronous, so one stack. */
const chain: object[] = [];
/** Nested errors written so far under the current outermost error. */
let nested = 0;

/**
 * An error reached inside another (a cause, an aggregate entry, a field of a thrown object): a marker
 * when it is already being written or past the limits, otherwise serializeError's form.
 */
function serializeNested(err: unknown, r: Redactor): SerializedError | ErrorMarker {
  if (chain.length === 0) return serializeError(err, r);
  if (typeof err === "object" && err !== null && chain.includes(err)) return CIRCULAR;
  if (chain.length > MAX_CAUSE_DEPTH || nested >= MAX_NESTED) return DEPTH;
  nested++;
  return serializeError(err, r);
}

/**
 * A plain, redacted form of anything thrown. `type` is the error's name, or the typeof of a non-error.
 * Type, message, code and stack are redacted, then message and stack are capped (2,000 and 8,000
 * characters). The `cause` and the first ten entries of an AggregateError's `errors` are serialised
 * the same way, five levels deep and 25 nested errors in all; one past those limits is written as
 * "[depth]", and one already being written as "[circular]". A thrown non-error object is walked like
 * `value` first, so its secret-named fields go. Without `r`, the credential shapes still apply.
 * It never throws.
 */
export function serializeError(err: unknown, r?: Redactor): SerializedError {
  const redactor = r ?? shapesOnly;
  if (chain.length === 0) nested = 0;
  if (typeof err === "object" && err !== null && isErrorLike(err)) {
    chain.push(err);
    try {
      return errorForm(err, redactor);
    } finally {
      chain.pop();
    }
  }
  const type = err === null ? "null" : typeof err;
  let message: string;
  if (typeof err === "string") message = err;
  else {
    try {
      const plain = typeof err === "object" && err !== null ? redactor.value(err) : err;
      message = JSON.stringify(plain) ?? safeString(err);
    } catch {
      message = safeString(err);
    }
  }
  return { type, message: cap(redactor.text(message), MAX_MESSAGE) };
}

function errorForm(err: object, redactor: Redactor): SerializedError {
  // Each read on its own: a throwing getter or proxy trap loses that property, never the line.
  const name = readSafe(err, "name", undefined);
  const message = readSafe(err, "message", UNREADABLE);
  const code = readSafe(err, "code", undefined);
  const stack = readSafe(err, "stack", undefined);
  const cause = readSafe(err, "cause", undefined);
  const errors = readSafe(err, "errors", undefined);
  const out: SerializedError = {
    type: redactor.text(typeof name === "string" && name !== "" ? name : "Error"),
    message: cap(redactor.text(typeof message === "string" ? message : UNREADABLE), MAX_MESSAGE),
  };
  if (typeof code === "string" || typeof code === "number") out.code = redactor.text(String(code));
  if (typeof stack === "string") out.stack = cap(redactor.text(stack), MAX_STACK);
  if (cause !== undefined) out.cause = serializeNested(cause, redactor);
  if (isArraySafe(errors))
    out.errors = errors.slice(0, MAX_AGGREGATE).map((e) => serializeNested(e, redactor));
  return out;
}

function isArraySafe(v: unknown): v is readonly unknown[] {
  try {
    return Array.isArray(v);
  } catch {
    return false;
  }
}
