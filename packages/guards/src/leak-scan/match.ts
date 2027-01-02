// How the leak rule matches a line or raw bytes: normalisation, the term classes, the generic classes and the
// in-memory self-check. Part of the dependency-free leak layer: node: built-ins and relative files only.

export interface LeakTerms {
  /** Lowercased; matched as case-insensitive substrings. Never exempt. */
  readonly brand: readonly string[];
  /** Normalised; matched as token prefixes. */
  readonly vocabulary: readonly string[];
  /** Normalised; matched as whole tokens. */
  readonly token: readonly string[];
}

export const TERM_CLASSES = ["brand", "vocabulary", "token"] as const;
export type TermClass = (typeof TERM_CLASSES)[number];
export const GENERIC_CLASSES = ["home-path", "email", "private-key", "credential"] as const;
export type GenericClass = (typeof GENERIC_CLASSES)[number];
export type LeakClass = TermClass | GenericClass;

/** No terms: only the generic classes match. */
export const NO_TERMS: LeakTerms = { brand: [], vocabulary: [], token: [] };

/**
 * Lowercases, splits camelCase and acronym boundaries (`APIClient` reads as `api client`), collapses every
 * non-alphanumeric run to one space, and pads with spaces, so every token starts after a space and ends before
 * one.
 */
export function normalize(text: string): string {
  return ` ${text
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .replace(/([A-Z]+)([A-Z][a-z])/g, "$1 $2")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")} `;
}

// A comment carrying "leak-ok: <reason>" exempts its line from vocabulary, token, home-path and email; never from
// brand, private-key or credential, because no comment makes a pasted secret safe to publish. The marker counts right
// after a comment opener (//, #, /* or <!--) that sits outside every quoted string, template and regex literal on
// the line; `#` opens a comment only at the start of the line or after a space, and `//` right after a colon is a
// URL. The words inside a string or a literal exempt nothing.
const LEAK_OK = /(?:\/\/|#|\/\*|<!--)\s*leak-ok:\s*\S/;
const COMMENT_OPENERS = ["<!--", "//", "/*", "#"] as const;
const COMMENT_CLOSERS: Readonly<Record<string, string>> = { "/*": "*/", "<!--": "-->" };
// The character before a "/" that starts a regex literal rather than a division ("" at the start of the line).
const BEFORE_REGEX = /^$|^[(,=:[!&|?{};+\-*%<>~^]$/;

function lastNonSpace(line: string, before: number): string {
  for (let i = before - 1; i >= 0; i--) if (!/\s/.test(line.charAt(i))) return line.charAt(i);
  return "";
}

/** The index that closes a quoted span or regex literal opened at `start`; -1 when the line never closes it. */
function literalEnd(line: string, start: number): number {
  const quote = line.charAt(start);
  let inClass = false;
  for (let i = start + 1; i < line.length; i++) {
    const c = line.charAt(i);
    if (c === "\\") i++;
    else if (quote === "/" && c === "[") inClass = true;
    else if (quote === "/" && c === "]") inClass = false;
    else if (c === quote && !inClass) return i;
  }
  return -1;
}

function opensComment(line: string, i: number, opener: string): boolean {
  if (opener === "#") return i === 0 || /\s/.test(line.charAt(i - 1));
  if (opener === "//") return line.charAt(i - 1) !== ":";
  return true;
}

/** True when a comment on the line carries the leak-ok marker with a reason. */
function hasLeakOk(line: string): boolean {
  for (let i = 0; i < line.length; i++) {
    const opener = COMMENT_OPENERS.find((o) => line.startsWith(o, i));
    if (opener !== undefined && opensComment(line, i, opener)) {
      const closer = COMMENT_CLOSERS[opener];
      const end = closer === undefined ? -1 : line.indexOf(closer, i + opener.length);
      if (LEAK_OK.test(line.slice(i, end === -1 ? undefined : end))) return true;
      if (end === -1) return false;
      i = end + (closer?.length ?? 0) - 1;
      continue;
    }
    const c = line.charAt(i);
    // A quote or slash the line never closes is plain text, such as the apostrophe in "don't".
    if (
      c === '"' ||
      c === "'" ||
      c === "`" ||
      (c === "/" && BEFORE_REGEX.test(lastNonSpace(line, i)))
    ) {
      const end = literalEnd(line, i);
      if (end !== -1) i = end;
    }
  }
  return false;
}

// Allowed home-path placeholders: <name>, $HOME, ${...}, ~, and generic account names that make up the whole
// account segment (so an account named "user.name" is not a placeholder).
const HOME_PLACEHOLDERS =
  "<|\\$|\\{|~|(?:runner|user|username|you|me|name|example|shared|Shared|someone|foo)(?![A-Za-z0-9._-])";

/**
 * The credential class: well-known token shapes with a fixed prefix and a fixed or minimum length, anchored so the
 * token is not part of a longer word. A false hit blocks a push, so every shape is precise; a logger's redaction
 * shapes may err wide and are kept apart. The README lists exactly these.
 *
 * No letter, digit or underscore may stand right before the prefix; a hyphen may, as in `token-<value>`. After the
 * token, a shape whose body has no hyphen ("closed") ends at a hyphen as at a word boundary; a shape whose body may
 * hold hyphens ("open") must not be followed by one, or a longer value would match on a prefix of it.
 */
type CredentialBody = "closed" | "open";
const CREDENTIAL_END: Readonly<Record<CredentialBody, string>> = {
  closed: "(?![A-Za-z0-9_])",
  open: "(?![A-Za-z0-9_-])",
};
const CREDENTIAL_SHAPES: readonly (readonly [string, CredentialBody])[] = [
  ["gh[pousr]_[A-Za-z0-9]{36}", "closed"], // GitHub classic and app tokens
  ["github_pat_[A-Za-z0-9_]{60,}", "closed"], // GitHub fine-grained tokens
  ["glpat-[A-Za-z0-9_-]{20,}", "open"], // GitLab personal access tokens
  ["npm_[A-Za-z0-9]{36}", "closed"], // npm access tokens
  ["(?:AKIA|ASIA)[0-9A-Z]{16}", "closed"], // AWS access key ids
  ["xox[abpr]-[A-Za-z0-9-]{10,}", "open"], // Slack tokens
  ["(?:sk|rk)_live_[A-Za-z0-9]{24,}", "closed"], // Stripe live secret and restricted keys
  ["AIza[0-9A-Za-z_-]{35}", "open"], // Google API keys
  ["sk-ant-[a-z]+[0-9]{2}-[A-Za-z0-9_-]{80,}", "open"], // Anthropic API and admin keys
  ["sk-(?:proj|svcacct|admin)-[A-Za-z0-9_-]{40,}", "open"], // OpenAI project, service-account and admin keys
];

/** The generic classes that a leak-ok comment may exempt, and those it never exempts. */
const EXEMPTABLE: readonly (readonly [GenericClass, RegExp])[] = [
  [
    "home-path",
    new RegExp(
      String.raw`(?:/Users/|/home/|\b[A-Za-z]:\\Users\\)(?!${HOME_PLACEHOLDERS})[A-Za-z0-9._-]+`,
    ),
  ],
  [
    "email",
    /(?<![A-Za-z0-9._%+-])(?!git@)[A-Za-z0-9._%+-]+@(?!(?:[A-Za-z0-9-]+\.)*example\.(?:com|org|net)\b|users\.noreply\.github\.com\b)[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}\b/,
  ],
];
const NEVER_EXEMPT: readonly (readonly [GenericClass, RegExp])[] = [
  ["private-key", /-----BEGIN (?:[A-Z0-9]+ )*PRIVATE KEY-----/],
  [
    "credential",
    new RegExp(
      `(?<![A-Za-z0-9_])(?:${CREDENTIAL_SHAPES.map(([shape, body]) => `${shape}${CREDENTIAL_END[body]}`).join("|")})`,
    ),
  ],
];
const GENERIC = [...EXEMPTABLE, ...NEVER_EXEMPT];

// Subresource-integrity values are random base64; substring and token matches inside them are noise.
const SRI = /\bsha(?:1|256|384|512)-[A-Za-z0-9+/]+={0,2}/g;

// The positions of a source map (ECMA-426) are numbers in the same alphabet, so they spell words by chance. Only a
// value that reads as positions all through is blanked: groups of 1, 4 or 5 numbers, each number ending in a digit
// below 32 (A-Z, a-f). Paths, names and embedded sources are other fields and stay.
const NUMBER = "[g-z0-9+/]*[A-Za-f]";
const SEGMENT = `(?:${NUMBER})(?:(?:${NUMBER}){3,4})?`;
const MAPPINGS = /("mappings"\s*:\s*")([A-Za-z0-9+/,;]*)(")/g;
const POSITIONS = new RegExp(`^${SEGMENT}$`);
const blankMappings = (line: string): string =>
  line.replace(MAPPINGS, (field: string, open: string, value: string, close: string) =>
    value.split(/[,;]/).every((part) => part === "" || POSITIONS.test(part)) ? open + close : field,
  );

/** The classes one line hits. `exempt` strings (the publisher fields) are removed before term matching. */
export function scanLine(input: string, terms: LeakTerms, exempt?: RegExp): LeakClass[] {
  const line = blankMappings(input.replace(SRI, "sri"));
  const termLine = exempt === undefined ? line : line.replace(exempt, " ");
  const found: LeakClass[] = [];
  const exemptLine = hasLeakOk(line);
  const lower = termLine.toLowerCase();
  if (terms.brand.some((term) => lower.includes(term))) found.push("brand");
  if (!exemptLine) {
    const normalized = normalize(termLine);
    if (terms.vocabulary.some((term) => normalized.includes(` ${term}`))) found.push("vocabulary");
    if (terms.token.some((term) => normalized.includes(` ${term} `))) found.push("token");
    for (const [rule, pattern] of EXEMPTABLE) if (pattern.test(line)) found.push(rule);
  }
  for (const [rule, pattern] of NEVER_EXEMPT) if (pattern.test(line)) found.push(rule);
  return found;
}

/**
 * True when a brand term appears in raw bytes, read as Latin-1 and as UTF-16LE from both an even and an odd
 * offset, so a wide string is found wherever it starts.
 */
export function brandInBytes(bytes: Uint8Array, terms: LeakTerms): boolean {
  if (terms.brand.length === 0) return false;
  const wide = new TextDecoder("utf-16le");
  const raws = [
    new TextDecoder("latin1").decode(bytes).toLowerCase(),
    wide.decode(bytes).toLowerCase(),
    wide.decode(bytes.subarray(1)).toLowerCase(),
  ];
  return terms.brand.some((term) => raws.some((raw) => raw.includes(term)));
}

/** Plant text per class; built at run time so no source file holds an offender. */
export const GENERIC_PLANTS: Readonly<Record<GenericClass, string>> = {
  "home-path": ["see ", "Users", "plantuser", "x"].join("/"),
  email: ["plant", "plant.invalid"].join("@"),
  "private-key": ["-----BEGIN", "RSA", "PRIVATE", "KEY-----"].join(" "),
  credential: ["ghp", "a".repeat(36)].join("_"),
};

/** Every term and every generic class must catch an in-memory plant; returns the classes that did not. */
export function selfCheck(terms: LeakTerms): LeakClass[] {
  const failed = new Set<LeakClass>();
  const expect = (cls: LeakClass, line: string): void => {
    if (!scanLine(line, terms).includes(cls)) failed.add(cls);
  };
  for (const term of terms.brand) expect("brand", `x${term}x`);
  for (const term of terms.vocabulary) {
    expect("vocabulary", `a ${term}s b`);
    // After an acronym: "HTTPWordTwo" must read as "http word two". Only words that open with two letters can
    // be written that way; a word such as "a1" or "4you" has no capital-then-lowercase boundary to split on.
    if (/^[a-z]{2}[a-z0-9]*(?: [a-z]{2}[a-z0-9]*)*$/.test(term)) {
      const camel = term
        .split(" ")
        .map((word) => `${word.charAt(0).toUpperCase()}${word.slice(1)}`)
        .join("");
      expect("vocabulary", `HTTP${camel}`);
    }
  }
  for (const term of terms.token) expect("token", `a-${term}/b`);
  for (const [cls] of GENERIC) expect(cls, GENERIC_PLANTS[cls]);
  return [...failed];
}
