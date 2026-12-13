import { inspect } from "node:util";
import { runInNewContext } from "node:vm";
import { err, isInvariantError, ok } from "@keel-kit/result";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import {
  defineEnv,
  type EnvContract,
  type EnvShape,
  type EnvSource,
  envGroup,
  envOneOf,
  envVar,
  formatProblems,
  type ReadFailure,
  ReadFailures,
  RUNTIME_MODES,
  Secret,
  schemaCoversUnset,
} from "../src/index.ts";
import { THENABLE_SEARCH_DEPTH } from "../src/parse.ts";
import { fakeEnvSource } from "../src/testing/env-source.ts";
import { appEnv, baseEnv, mailEnv } from "./fixtures/app-env.ts";
import { promiseEnv } from "./fixtures/promise-env.ts";

const DEV_OK = {
  NODE_ENV: "development",
  APP_DATABASE_URL: "postgres://db.example.com/app",
  APP_MAIL_MAIL_FROM: "app@example.com",
  APP_MAIL_OUTBOX_FILE: "outbox.jsonl",
};

/** The kind and name of every problem a load reports, in order; [] when it loads. */
function problems(
  c: EnvContract<EnvShape>,
  env: Record<string, string>,
  files?: Record<string, string>,
): string[][] {
  const r = c.load(fakeEnvSource(env, files));
  return r.ok ? [] : r.error.problems.map((p) => [p.kind, p.name]);
}

function messages(c: EnvContract<EnvShape>, env: Record<string, string>): string {
  const r = c.load(fakeEnvSource(env));
  return r.ok ? "" : r.error.problems.map((p) => p.message).join("\n");
}

const thrown = (fn: () => unknown): unknown => {
  try {
    fn();
  } catch (e) {
    return e;
  }
  return undefined;
};

describe("load", () => {
  it("loads typed values, defaults and secrets in development", () => {
    const r = appEnv.load(fakeEnvSource(DEV_OK));
    if (!r.ok) throw new Error(formatProblems(r.error.problems));
    const { values } = r.value;
    expect(r.value.mode).toBe("development");
    expect(values.PORT).toBe(3000);
    expect(values.ORIGIN).toBeUndefined();
    expect(values.DATABASE_URL).toBeInstanceOf(Secret);
    expect(values.DATABASE_URL.reveal()).toBe(DEV_OK.APP_DATABASE_URL);
    expect(values.SESSION_KEY).toBeUndefined();
    expect(values.push).toBeUndefined();
    expect(values.mail).toEqual({ which: "outbox", values: { OUTBOX_FILE: "outbox.jsonl" } });
    expect(r.value.secretValues()).toEqual([DEV_OK.APP_DATABASE_URL]);
    expect(Object.isFrozen(values)).toBe(true);
  });

  it("reports every problem at once, in declaration order", () => {
    expect(problems(appEnv, { APP_PORT: "0", APP_TYPO: "1" })).toEqual([
      ["invalid", "APP_PORT"],
      ["missing", "APP_ORIGIN"],
      ["missing", "APP_DATABASE_URL"],
      ["missing", "APP_SESSION_KEY"],
      ["missing", "APP_MAIL_MAIL_FROM"],
      ["none_of_required", "mail transport"],
      ["unknown_prefixed", "APP_TYPO"],
    ]);
  });

  it("treats an empty variable as unset", () => {
    expect(problems(appEnv, { ...DEV_OK, APP_DATABASE_URL: "", APP_PORT: "" })).toEqual([
      ["missing", "APP_DATABASE_URL"],
    ]);
  });

  it("names the variable but never its value in a message", () => {
    const text = messages(appEnv, {
      ...DEV_OK,
      APP_PORT: "port-value-xyz",
      APP_SESSION_KEY: "short-secret-xyz",
    });
    expect(text).toContain("APP_PORT is invalid");
    expect(text).toContain("APP_SESSION_KEY is invalid: too_small");
    expect(text).not.toContain("value-xyz");
    expect(text).not.toContain("secret-xyz");
  });

  it("requires a variable only in the modes of requiredIn, and uses the default elsewhere", () => {
    const c = defineEnv({
      prefix: "",
      modeVar: "MODE",
      vars: {
        LEVEL: envVar(z.string(), {
          description: "Level.",
          default: "info",
          requiredIn: ["production"],
        }),
      },
    });
    expect(problems(c, { MODE: "production" })).toEqual([["missing", "LEVEL"]]);
    const dev = c.load(fakeEnvSource({ MODE: "test" }));
    expect(dev.ok && dev.value.values.LEVEL).toBe("info");
  });

  it("lets a schema that accepts undefined decide the unset value", () => {
    const c = defineEnv({
      prefix: "",
      vars: {
        A: envVar(z.string().optional(), { description: "A." }),
        B: envVar(z.coerce.number().default(7), { description: "B." }),
      },
    });
    const r = c.load(fakeEnvSource({}));
    expect(r.ok && r.value.values).toEqual({ A: undefined, B: 7 });
  });

  it("reports a coercing schema left unset as missing instead of inventing a value", () => {
    const c = defineEnv({
      prefix: "",
      modeVar: "MODE",
      vars: {
        S: envVar(z.coerce.string(), { description: "S." }),
        B: envVar(z.coerce.boolean(), { description: "B." }),
        A: envVar(z.any(), { description: "A." }),
        P: envVar(z.coerce.string(), { description: "P.", requiredIn: ["production"] }),
      },
    });
    expect(problems(c, {})).toEqual([
      ["missing", "S"],
      ["missing", "B"],
      ["missing", "A"],
      ["missing", "P"],
    ]);
    const dev = c.load(fakeEnvSource({ MODE: "development", S: "s", B: "1", A: "a" }));
    expect(dev.ok && dev.value.values.P).toBeUndefined();
  });

  it("leaves an optional secret undefined while unset and wraps it once set", () => {
    const c = defineEnv({
      prefix: "",
      vars: { S: envVar(z.string().optional(), { description: "S.", secret: true }) },
    });
    const unset = c.load(fakeEnvSource({}));
    expect(unset.ok && unset.value.values.S).toBeUndefined();
    const set = c.load(fakeEnvSource({ S: "s3cret" }));
    expect(set.ok && set.value.values.S?.reveal()).toBe("s3cret");
    expect(c.manifest().entries.map((e) => e.requiredIn)).toEqual([[]]);
  });
});

describe("mode", () => {
  it("is production when the mode variable is unset or no mode variable is declared", () => {
    expect(problems(appEnv, { ...DEV_OK, NODE_ENV: "" })).toContainEqual(["missing", "APP_ORIGIN"]);
    const c = defineEnv({ prefix: "X_", vars: {} });
    const r = c.load(fakeEnvSource({}));
    expect(r.ok && r.value.mode).toBe("production");
  });

  it("reports an unknown mode as invalid and judges the rest as production", () => {
    expect(problems(appEnv, { ...DEV_OK, NODE_ENV: "staging" })).toEqual([
      ["invalid", "NODE_ENV"],
      ["missing", "APP_ORIGIN"],
      ["missing", "APP_SESSION_KEY"],
    ]);
  });
});

describe("secret files", () => {
  const FILE_ENV = { ...DEV_OK, APP_DATABASE_URL: "", APP_DATABASE_URL_FILE: "/run/db" };
  /** The secret read from a file with this content, or the kinds of the problems. */
  const read = (content: string): unknown => {
    const r = appEnv.load(fakeEnvSource(FILE_ENV, { "/run/db": content }));
    return r.ok ? r.value.values.DATABASE_URL.reveal() : r.error.problems.map((p) => p.kind).join();
  };

  it("reads a secret from the file its _FILE variable names, without the final line break", () => {
    const r = appEnv.load(fakeEnvSource(FILE_ENV, { "/run/db": " pg://x \r\n\n" }));
    expect(r.ok && r.value.values.DATABASE_URL.reveal()).toBe(" pg://x ");
    expect(r.ok && r.value.secretValues()).toEqual([" pg://x "]);
  });

  it("refuses a secret set both directly and as a file", () => {
    expect(
      problems(appEnv, { ...FILE_ENV, APP_DATABASE_URL: "pg://y" }, { "/run/db": "pg://x" }),
    ).toEqual([["value_and_file", "APP_DATABASE_URL"]]);
  });

  it("names the _FILE variable when its file is missing or empty", () => {
    expect(problems(appEnv, FILE_ENV)).toEqual([["file_unreadable", "APP_DATABASE_URL_FILE"]]);
    expect(problems(appEnv, FILE_ENV, { "/run/db": " \n" })).toEqual([
      ["file_empty", "APP_DATABASE_URL_FILE"],
    ]);
  });

  it("never repeats what a _FILE variable holds, which may be the secret pasted in by mistake", () => {
    const CANARY = "guard-canary-9Kd3";
    const r = appEnv.load(fakeEnvSource({ ...FILE_ENV, APP_DATABASE_URL_FILE: CANARY }));
    expect(r.ok ? [] : r.error.problems.map((p) => [p.kind, p.name, p.message])).toEqual([
      [
        "file_unreadable",
        "APP_DATABASE_URL_FILE",
        "APP_DATABASE_URL_FILE names a file that cannot be read (not found)",
      ],
    ]);
    const cause = r.ok ? undefined : r.error.problems[0]?.cause;
    expect(ReadFailures.is(cause) && [cause.kind, cause.message, cause.cause]).toEqual([
      "not_found",
      "not found",
      undefined,
    ]);
    // A source whose failure quotes the path: the load keeps its kind alone.
    const quoting = fakeEnvSource({ ...FILE_ENV, APP_DATABASE_URL_FILE: CANARY });
    const leaky = appEnv.load({
      env: quoting.env,
      readFile: (path) =>
        err(
          ReadFailures.make("permission_denied", `cannot open ${path}`, undefined, new Error(path)),
        ),
    });
    expect(leaky.ok ? "" : formatProblems(leaky.error.problems)).toContain("(no permission)");
    expect(
      JSON.stringify(leaky) + String(leaky.ok ? "" : leaky.error.problems[0]?.cause),
    ).not.toContain(CANARY);
    const empty = appEnv.load(
      fakeEnvSource({ ...FILE_ENV, APP_DATABASE_URL_FILE: CANARY }, { [CANARY]: "\n" }),
    );
    expect(empty.ok ? [] : empty.error.problems.map((p) => [p.kind, p.message, p.cause])).toEqual([
      ["file_empty", "APP_DATABASE_URL_FILE names a file that holds no value", undefined],
    ]);
  });

  it("takes a source that throws or returns no text as unreadable, and keeps nothing of it", () => {
    const CANARY = "guard-canary-9Kd3";
    const env = { ...FILE_ENV, APP_DATABASE_URL_FILE: CANARY };
    const sources: EnvSource[] = [
      {
        env,
        readFile: (path) => {
          throw new Error(`cannot read ${path} ${CANARY}`);
        },
      },
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- a source that lies is the attack
      { env, readFile: () => ok(42 as unknown as string) },
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- a source that lies is the attack
      { env, readFile: () => err({ kind: CANARY, message: CANARY } as unknown as ReadFailure) },
    ];
    for (const source of sources) {
      const r = appEnv.load(source);
      expect(r.ok ? [] : r.error.problems.map((p) => [p.kind, p.name, p.message])).toEqual([
        [
          "file_unreadable",
          "APP_DATABASE_URL_FILE",
          "APP_DATABASE_URL_FILE names a file that cannot be read (unreadable)",
        ],
      ]);
      const cause = r.ok ? undefined : r.error.problems[0]?.cause;
      expect(ReadFailures.is(cause) && [cause.kind, cause.cause]).toEqual([
        "unreadable",
        undefined,
      ]);
      expect(inspect(r, { depth: 10, showHidden: true })).not.toContain(CANARY);
    }
  });

  it("drops a byte order mark and the final line breaks, a lone CR included, and keeps spaces", () => {
    expect(read("\uFEFFpg://x\r\n")).toBe("pg://x");
    expect(read("pg://x\r")).toBe("pg://x");
    expect(read("pg://x \n\r\n")).toBe("pg://x ");
    expect(read("pg://\uFEFFx")).toBe("pg://\uFEFFx");
    expect(read("\0")).toBe("file_empty");
    expect(read("\uFEFF\0\n")).toBe("file_empty");
  });

  it("accepts _FILE only for a secret, and says so", () => {
    expect(problems(appEnv, { ...DEV_OK, APP_PORT_FILE: "/run/port" })).toEqual([
      ["unknown_prefixed", "APP_PORT_FILE"],
    ]);
    expect(messages(appEnv, { ...DEV_OK, APP_PORT_FILE: "/run/port" })).toBe(
      "APP_PORT_FILE starts with APP_ but is not declared; APP_PORT is not a secret, and only secrets accept _FILE",
    );
  });
});

describe("a schema that throws", () => {
  const SECRET = "throwing-canary-Wm4zT8";
  const boom = (): never => {
    throw new Error(`refused ${SECRET}`);
  };
  const env = defineEnv({
    prefix: "T_",
    vars: {
      CREDS: envVar(
        z.string().transform((s): unknown => JSON.parse(s)),
        { description: "Service account JSON.", secret: true },
      ),
      TOKEN: envVar(z.string().refine(boom), { description: "Token.", secret: true }),
      NAME: envVar(z.string().transform(boom), { description: "Name." }),
      // Its prefault meets a transform that throws, so it does not take the unset case: required.
      LEVEL: envVar(z.string().transform(boom).prefault("info"), { description: "Level." }),
      PORT: envVar(z.coerce.number(), { description: "Port." }),
    },
  });

  it("is invalid, named by the variable alone, and every other problem is still reported", () => {
    const r = env.load(
      fakeEnvSource(
        { T_CREDS: SECRET, T_NAME: SECRET, T_TOKEN_FILE: "/run/token" },
        {
          "/run/token": `${SECRET}\n`,
        },
      ),
    );
    expect(r.ok ? [] : r.error.problems.map((p) => [p.kind, p.name])).toEqual([
      ["invalid", "T_CREDS"],
      ["invalid", "T_TOKEN"],
      ["invalid", "T_NAME"],
      ["missing", "T_LEVEL"],
      ["missing", "T_PORT"],
    ]);
    expect(r.ok ? undefined : r.error.problems[0]?.message).toBe(
      "T_CREDS is invalid: its schema threw instead of returning an issue (report a bad value with ctx.addIssue)",
    );
    // Neither the thrown error nor its message, which may quote the value, is kept anywhere.
    expect(r.ok ? [] : r.error.problems.map((p) => p.cause)).toEqual([
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
    ]);
    expect(JSON.stringify(r)).not.toContain(SECRET);
    expect(r.ok ? "" : formatProblems(r.error.problems)).not.toContain("canary");
  });
});

/** The reasons of the promises that reject unobserved while `run` and the microtasks after it run. */
async function unhandled(run: () => void): Promise<unknown[]> {
  const rejected: unknown[] = [];
  const onRejection = (reason: unknown): void => {
    rejected.push(reason);
  };
  process.on("unhandledRejection", onRejection);
  try {
    run();
    // A rejection nobody observed is reported once the microtasks have run, before the next turn.
    await new Promise((resolve) => setImmediate(resolve));
  } finally {
    process.off("unhandledRejection", onRejection);
  }
  return rejected;
}

const reject = (s: string): Promise<never> => Promise.reject(new Error(`bad ${s}`));

/** `inner` held `levels` plain objects below the top. */
const nest = (levels: number, inner: unknown): unknown =>
  levels === 0 ? inner : { o: nest(levels - 1, inner) };

describe("a schema that returns a promise", () => {
  const CANARY = "async-canary-7Hq2";

  it("is invalid, shows no value, and leaves no promise to reject unhandled", async () => {
    let r = promiseEnv.load(fakeEnvSource({}));
    const rejected = await unhandled(() => {
      r = promiseEnv.load(
        fakeEnvSource({ P_CREDS: `{"k":"${CANARY}`, P_TOKEN: CANARY, P_TRIMMED: CANARY }),
      );
    });
    expect(rejected).toEqual([]);
    expect(r.ok ? [] : r.error.problems.map((p) => [p.kind, p.name, p.message])).toEqual([
      [
        "invalid",
        "P_CREDS",
        "P_CREDS is invalid: its schema returned a promise; env schemas must be synchronous",
      ],
      [
        "invalid",
        "P_TOKEN",
        "P_TOKEN is invalid: its schema returned a promise; env schemas must be synchronous",
      ],
      [
        "invalid",
        "P_TRIMMED",
        "P_TRIMMED is invalid: its schema threw instead of returning an issue (report a bad value with ctx.addIssue)",
      ],
    ]);
    expect(JSON.stringify(r)).not.toContain(CANARY);
  });

  it("catches an async superRefine, which only running reveals, when it loads", async () => {
    const c = defineEnv({
      prefix: "",
      vars: {
        S: envVar(
          z.string().superRefine(async (s) => {
            throw new Error(`refused ${s}`);
          }),
          { description: "S.", secret: true },
        ),
      },
    });
    let found: string[][] = [];
    expect(await unhandled(() => (found = problems(c, { S: CANARY })))).toEqual([]);
    expect(found).toEqual([["invalid", "S"]]);
  });

  it("finds a promise in a Map, a Set, a symbol key, an Error and to the stated depth", async () => {
    const builds: ((s: string) => unknown)[] = [
      (s) => new Map([["p", reject(s)]]),
      (s) => new Map([[reject(s), "v"]]),
      (s) => new Set([reject(s)]),
      (s) => ({ [Symbol("p")]: reject(s) }),
      (s) => new Error("e", { cause: reject(s) }),
      (s) => nest(THENABLE_SEARCH_DEPTH, reject(s)),
    ];
    for (const build of builds) {
      const c = defineEnv({
        prefix: "",
        vars: { S: envVar(z.string().transform(build), { description: "S.", secret: true }) },
      });
      let found: string[][] = [];
      expect(await unhandled(() => (found = problems(c, { S: CANARY })))).toEqual([]);
      expect(found).toEqual([["invalid", "S"]]);
    }
  });

  it("loads a value whose promise sits where it is not looked for, the stated limit: a class instance, too deep", () => {
    // The promise never settles: the app that starts one inside what its schema builds owns it.
    class Client {
      readonly ready = new Promise<void>(() => undefined);
    }
    const tooDeep = nest(THENABLE_SEARCH_DEPTH + 1, new Promise<void>(() => undefined));
    for (const build of [() => new Client(), () => tooDeep]) {
      const c = defineEnv({
        prefix: "",
        vars: { S: envVar(z.string().transform(build), { description: "S.", secret: true }) },
      });
      expect(problems(c, { S: CANARY })).toEqual([]);
    }
  });

  it("is refused when declared with an async function anywhere in its schema", () => {
    const schemas = [
      z.string().transform(async (s) => s),
      z.string().refine(async () => true),
      z.string().check(async () => undefined),
      z.preprocess(async (v) => v, z.string()),
      z
        .string()
        .optional()
        .pipe(
          z
            .string()
            .transform(async (s) => s)
            .optional(),
        ),
      z.lazy(() => z.string().refine(async () => true)),
    ];
    for (const schema of schemas)
      expect(isInvariantError(thrown(() => envVar(schema, { description: "x" })))).toBe(true);
  });
});

const CANARY = "guard-canary-9Kd3";
const throwing = (i: { input?: unknown }): never => {
  throw new Error(`bad ${String(i.input)}`);
};
const rejecting = (i: { input?: unknown }): string =>
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- an error function that lies is the attack
  Promise.reject(new Error(`bad ${String(i.input)}`)) as unknown as string;

/** Loads `c` over `env`, and returns what it reported and every rejection left unobserved. */
async function loadWatched(
  c: EnvContract<EnvShape>,
  env: Record<string, string>,
): Promise<{ shown: string; found: string[][]; rejected: unknown[] }> {
  let r = c.load(fakeEnvSource({}));
  const rejected = await unhandled(() => {
    r = c.load(fakeEnvSource(env));
  });
  const found = r.ok ? [] : r.error.problems.map((p) => [p.kind, p.name, p.message]);
  const causes = r.ok ? [] : r.error.problems.map((p) => p.cause);
  return { shown: JSON.stringify([r, found, causes]), found, rejected };
}

describe("app code that zod runs out of a plain parse's reach", () => {
  it("never runs a secret's error function, and runs a non-secret's inside the guard", async () => {
    let calls = 0;
    const counted = (): string => {
      calls++;
      return "counted";
    };
    const c = defineEnv({
      prefix: "E_",
      vars: {
        THROWS: envVar(z.string().min(99, { error: throwing }), {
          description: "T.",
          secret: true,
        }),
        REJECTS: envVar(z.string().min(99, { error: rejecting }), {
          description: "R.",
          secret: true,
        }),
        COUNTED: envVar(z.string().min(99, { error: counted }), {
          description: "C.",
          secret: true,
        }),
        NAME: envVar(z.string().min(99, { error: throwing }), { description: "N." }),
        LABEL: envVar(z.string().min(99, { error: rejecting }), { description: "L." }),
        PLAIN: envVar(z.string().min(99, { error: counted }), { description: "P." }),
        // zod makes the messages of the issues a .catch() swallows while parsing, a secret's too.
        CAUGHT: envVar(z.string().pipe(z.string().min(99, { error: rejecting }).catch("c")), {
          description: "C.",
          secret: true,
        }),
      },
    });
    const env = Object.fromEntries(
      ["THROWS", "REJECTS", "COUNTED", "NAME", "LABEL", "PLAIN", "CAUGHT"].map((k) => [
        `E_${k}`,
        CANARY,
      ]),
    );
    const { shown, found, rejected } = await loadWatched(c, env);
    expect(rejected).toEqual([]);
    expect(found).toEqual([
      ["invalid", "E_THROWS", "E_THROWS is invalid: too_small"],
      ["invalid", "E_REJECTS", "E_REJECTS is invalid: too_small"],
      ["invalid", "E_COUNTED", "E_COUNTED is invalid: too_small"],
      ["invalid", "E_NAME", threw("E_NAME")],
      ["invalid", "E_LABEL", returnedPromise("E_LABEL")],
      ["invalid", "E_PLAIN", "E_PLAIN is invalid: counted"],
      ["invalid", "E_CAUGHT", returnedPromise("E_CAUGHT")],
    ]);
    expect(calls).toBe(1);
    expect(shown).not.toContain(CANARY);
  });

  it("runs a global error function inside the guard too", async () => {
    const before = z.config().customError;
    for (const customError of [throwing, rejecting]) {
      z.config({ customError });
      try {
        const c = defineEnv({
          prefix: "",
          vars: { V: envVar(z.string().min(99), { description: "V." }) },
        });
        const { shown, found, rejected } = await loadWatched(c, { V: CANARY });
        expect(rejected).toEqual([]);
        expect(found.map((p) => p[2])).toEqual([
          customError === throwing ? threw("V") : returnedPromise("V"),
        ]);
        expect(shown).not.toContain(CANARY);
      } finally {
        z.config({ customError: before });
      }
    }
  });

  it("treats a thenable from any realm as a returned promise and observes it", async () => {
    const Foreign: PromiseConstructor = runInNewContext("Promise");
    const c = defineEnv({
      prefix: "F_",
      vars: {
        FOREIGN: envVar(
          z.string().transform((s) => Foreign.reject(new Error(`bad ${s}`))),
          { description: "F.", secret: true },
        ),
        HANDMADE: envVar(
          z.string().transform((s) => ({
            // oxlint-disable-next-line unicorn/no-thenable -- a hand-made thenable is the attack
            then: (_ok: unknown, fail: (e: unknown) => void) => fail(new Error(`bad ${s}`)),
          })),
          { description: "H.", secret: true },
        ),
        NESTED: envVar(
          z.string().transform((s) => ({ inner: [Foreign.reject(new Error(`bad ${s}`))] })),
          { description: "N." },
        ),
      },
    });
    const { shown, found, rejected } = await loadWatched(c, {
      F_FOREIGN: CANARY,
      F_HANDMADE: CANARY,
      F_NESTED: CANARY,
    });
    expect(rejected).toEqual([]);
    expect(found.map((p) => p[2])).toEqual([
      returnedPromise("F_FOREIGN"),
      returnedPromise("F_HANDMADE"),
      returnedPromise("F_NESTED"),
    ]);
    expect(shown).not.toContain(CANARY);
  });

  it("lists only zod's own issue codes for a secret, so a code set to the value reads as custom", async () => {
    const c = defineEnv({
      prefix: "",
      vars: {
        S: envVar(
          z.string().superRefine((s, ctx) => {
            // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the cast is the attack
            ctx.addIssue({ code: s as "custom", message: "x", path: [s] });
          }),
          { description: "S.", secret: true },
        ),
      },
    });
    const { shown, found } = await loadWatched(c, { S: CANARY });
    expect(found).toEqual([["invalid", "S", "S is invalid: custom"]]);
    expect(shown).not.toContain(CANARY);
  });

  it("refuses an async error function when declared", () => {
    // @ts-expect-error zod's types refuse an async error function too
    const schema = z.string().min(1, { error: async () => "x" });
    expect(isInvariantError(thrown(() => envVar(schema, { description: "x" })))).toBe(true);
  });
});

const threw = (name: string): string =>
  `${name} is invalid: its schema threw instead of returning an issue (report a bad value with ctx.addIssue)`;
const returnedPromise = (name: string): string =>
  `${name} is invalid: its schema returned a promise; env schemas must be synchronous`;

describe("groups", () => {
  const PUSH = { APP_VAPID_PUBLIC_KEY: "pub", APP_VAPID_PRIVATE_KEY: "priv" };

  it("reports each member set while the switch is off", () => {
    expect(problems(appEnv, { ...DEV_OK, ...PUSH })).toEqual([
      ["stray_while_off", "APP_VAPID_PUBLIC_KEY"],
      ["stray_while_off", "APP_VAPID_PRIVATE_KEY"],
    ]);
    expect(problems(appEnv, { ...DEV_OK, ...PUSH, APP_PUSH: "off" })).toHaveLength(2);
  });

  it("requires every member once the switch is on", () => {
    expect(problems(appEnv, { ...DEV_OK, APP_PUSH: "on", APP_VAPID_PUBLIC_KEY: "pub" })).toEqual([
      ["partial_group", "APP_VAPID_PRIVATE_KEY"],
    ]);
    const r = appEnv.load(fakeEnvSource({ ...DEV_OK, ...PUSH, APP_PUSH: "true" }));
    expect(r.ok && r.value.values.push?.VAPID_PUBLIC_KEY).toBe("pub");
    expect(r.ok && r.value.values.push?.VAPID_PRIVATE_KEY.reveal()).toBe("priv");
  });

  it("refuses a switch that is neither on nor off", () => {
    expect(problems(appEnv, { ...DEV_OK, APP_PUSH: "yes please" })).toEqual([
      ["invalid", "APP_PUSH"],
    ]);
  });

  it("turns a group without a switch on with any member and names the missing ones", () => {
    const c = defineEnv({
      prefix: "",
      vars: {
        g: envGroup({
          group: "g",
          vars: {
            A: envVar(z.string(), { description: "A." }),
            B: envVar(z.string(), { description: "B." }),
            C: envVar(z.string(), { description: "C.", default: "c" }),
          },
        }),
      },
    });
    const none = c.load(fakeEnvSource({}));
    expect(none.ok && none.value.values.g).toBeUndefined();
    expect(problems(c, { C: "x" })).toEqual([
      ["partial_group", "A"],
      ["partial_group", "B"],
    ]);
    expect(messages(c, { A: "x" })).toBe("g is incomplete: B is unset while A is set");
    const all = c.load(fakeEnvSource({ A: "a", B: "b" }));
    expect(all.ok && all.value.values.g).toEqual({ A: "a", B: "b", C: "c" });
  });
});

describe("envOneOf", () => {
  it("reports two groups set as conflicting_groups, naming what is set", () => {
    const env = {
      ...DEV_OK,
      APP_MAIL_SMTP_HOST: "smtp.example.com",
      APP_MAIL_SMTP_PASSWORD: "pw",
    };
    expect(problems(appEnv, env)).toEqual([["conflicting_groups", "mail transport"]]);
    expect(messages(appEnv, env)).toBe(
      "mail transport: set only one of outbox, smtp; set now: outbox (APP_MAIL_OUTBOX_FILE) and smtp (APP_MAIL_SMTP_HOST, APP_MAIL_SMTP_PASSWORD)",
    );
  });

  it("reports a required choice with no group set, naming every member", () => {
    const { APP_MAIL_OUTBOX_FILE: _, ...env } = DEV_OK;
    expect(messages(appEnv, env)).toBe(
      "mail transport: set one of outbox (APP_MAIL_OUTBOX_FILE) or smtp (APP_MAIL_SMTP_HOST, APP_MAIL_SMTP_PORT, APP_MAIL_SMTP_PASSWORD)",
    );
  });

  it("gives the chosen group with its key, and undefined for an optional choice left unset", () => {
    const { APP_MAIL_OUTBOX_FILE: _, ...env } = DEV_OK;
    const r = appEnv.load(
      fakeEnvSource({ ...env, APP_MAIL_SMTP_HOST: "h", APP_MAIL_SMTP_PASSWORD: "pw" }),
    );
    expect(r.ok && r.value.values.mail.which).toBe("smtp");
    expect(
      r.ok && r.value.values.mail.which === "smtp" && r.value.values.mail.values.SMTP_PORT,
    ).toBe(465);
    const optional = defineEnv({
      prefix: "",
      vars: {
        o: envOneOf({
          name: "o",
          required: false,
          groups: {
            a: envGroup({ group: "a", vars: { A: envVar(z.string(), { description: "A." }) } }),
          },
        }),
      },
    });
    const none = optional.load(fakeEnvSource({}));
    expect(none.ok && none.value.values.o).toBeUndefined();
  });
});

describe("prefixes and merge", () => {
  it("checks undeclared variables under every merged prefix and ignores other names", () => {
    expect(
      problems(appEnv, {
        ...DEV_OK,
        APP_MAIL_TYPO: "1",
        APP_MAIL_SMTP_PASSWORD_FILE: "",
        OTHER_X: "1",
      }),
    ).toEqual([["unknown_prefixed", "APP_MAIL_TYPO"]]);
  });

  it("refuses a key or variable declared twice, two mode variables and a foreign contract", () => {
    const errors = [
      () => appEnv.merge(mailEnv("APP_OTHER_")),
      () =>
        baseEnv.merge(
          defineEnv({ prefix: "APP_PO", vars: { RT: envVar(z.string(), { description: "x" }) } }),
        ),
      () => baseEnv.merge(defineEnv({ prefix: "", modeVar: "MODE", vars: {} })),
      () => baseEnv.merge({ ...mailEnv("M_") }),
      () => defineEnv({ prefix: "A_", vars: { "B-C": envVar(z.string(), { description: "x" }) } }),
    ].map(thrown);
    expect(errors.map(isInvariantError)).toEqual([true, true, true, true, true]);
  });
});

describe("an unset variable, by kind of schema", () => {
  // Whether the schema declares the unset case, and what an unset variable then loads as.
  const MISSING = "missing";
  const cases: [string, z.ZodType, boolean, unknown][] = [
    ["z.coerce.string()", z.coerce.string(), false, MISSING],
    ["z.coerce.boolean()", z.coerce.boolean(), false, MISSING],
    ["z.any()", z.any(), false, MISSING],
    ["z.unknown()", z.unknown(), false, MISSING],
    ["z.stringbool()", z.stringbool(), false, MISSING],
    [".optional()", z.string().optional(), true, undefined],
    [".default()", z.string().default("d"), true, "d"],
    [".catch()", z.string().catch("c"), true, "c"],
    [".nullish()", z.string().nullish(), true, undefined],
    ["a union with z.undefined()", z.union([z.string(), z.undefined()]), true, undefined],
    [
      "a union with an .optional() option",
      z.union([z.number(), z.string().optional()]),
      true,
      undefined,
    ],
    [
      "a union with z.undefined() piped into a string",
      z.union([z.string(), z.undefined()]).pipe(z.string()),
      false,
      MISSING,
    ],
    [
      ".optional() piped into a required string",
      z.string().optional().pipe(z.string()),
      false,
      MISSING,
    ],
    [
      ".optional() piped into .min(8)",
      z.string().optional().pipe(z.string().min(8)),
      false,
      MISSING,
    ],
    [
      ".optional() with a refinement that refuses undefined",
      z
        .string()
        .optional()
        .refine((v) => v !== undefined, "must be set"),
      false,
      MISSING,
    ],
    [
      ".optional() with a transform that fills it in",
      z
        .string()
        .optional()
        .transform((v) => v ?? "fb"),
      true,
      "fb",
    ],
    [
      ".default() piped into a check it fails",
      z.string().default("d").pipe(z.string().min(5)),
      false,
      MISSING,
    ],
    [
      ".default() piped into a check it passes",
      z.string().default("ddddd").pipe(z.string().min(5)),
      true,
      "ddddd",
    ],
    [
      ".nullish() piped into a required string",
      z.string().nullish().pipe(z.string()),
      false,
      MISSING,
    ],
    [".nullable().optional()", z.string().nullable().optional(), true, undefined],
    ["z.preprocess()", z.preprocess((v) => v, z.string()), false, MISSING],
    [
      "z.preprocess() into a list",
      z.preprocess((v) => String(v).split(","), z.array(z.string())),
      false,
      MISSING,
    ],
    [
      "z.preprocess().optional()",
      z.preprocess((v) => String(v).split(","), z.array(z.string())).optional(),
      true,
      undefined,
    ],
    [
      ".optional() piped into .optional()",
      z.string().optional().pipe(z.string().optional()),
      true,
      undefined,
    ],
    [
      "a transform after .optional()",
      z
        .string()
        .optional()
        .transform((s) => s?.length),
      true,
      undefined,
    ],
    ["z.lazy()", z.lazy(() => z.string()), false, MISSING],
    ["z.lazy() of .optional()", z.lazy(() => z.string().optional()), true, undefined],
    // zod's types refuse a pipe into .optional(); .catch() takes the same input as the string it wraps.
    ["a pipe into .catch()", z.string().pipe(z.string().catch("c")), false, MISSING],
  ];

  it.each(cases)("%s", (_label, schema, covers, loads) => {
    expect(schemaCoversUnset(schema)).toBe(covers);
    const c = defineEnv({ prefix: "U_", vars: { V: envVar(schema, { description: "V." }) } });
    const r = c.load(fakeEnvSource({}));
    expect(r.ok ? r.value.values.V : r.error.problems.map((p) => p.kind).join()).toEqual(loads);
  });

  it("keeps a preprocessed secret and variable required, in load, example() and manifest()", () => {
    const trim = z.preprocess((v) => (typeof v === "string" ? v.trim() : v), z.string());
    const c = defineEnv({
      prefix: "Q_",
      vars: {
        NAME: envVar(trim, { description: "Name." }),
        TOKEN: envVar(trim, { description: "Token.", secret: true }),
      },
    });
    expect(problems(c, {})).toEqual([
      ["missing", "Q_NAME"],
      ["missing", "Q_TOKEN"],
    ]);
    expect(c.manifest().entries.map((e) => e.requiredIn)).toEqual([[...RUNTIME_MODES]]);
    expect(c.example()).not.toContain("optional");
    const r = c.load(fakeEnvSource({ Q_NAME: " n ", Q_TOKEN: " t " }));
    expect(r.ok && [r.value.values.NAME, r.value.values.TOKEN.reveal()]).toEqual(["n", "t"]);
  });

  it("declares, without running it, a preprocess that throws on undefined", () => {
    const refuse = z.preprocess((v) => {
      if (v === undefined) throw new Error("unset");
      return v;
    }, z.string());
    const c = defineEnv({
      prefix: "",
      vars: { S: envVar(refuse, { description: "S.", secret: true }) },
    });
    expect(problems(c, {})).toEqual([["missing", "S"]]);
  });

  it("keeps an optional secret whose transform throws on undefined required, as it takes no unset case", () => {
    const c = defineEnv({
      prefix: "",
      vars: {
        S: envVar(
          z
            .string()
            .optional()
            .transform((s): string => {
              if (s === undefined) throw new Error("unset");
              return s;
            }),
          { description: "S.", secret: true },
        ),
      },
    });
    expect(problems(c, {})).toEqual([["missing", "S"]]);
    expect(c.manifest().entries.map((e) => e.requiredIn)).toEqual([[...RUNTIME_MODES]]);
  });

  it("agrees in load, manifest(), example() and vars() when the schema refuses the unset case it declares", () => {
    const c = defineEnv({
      prefix: "P_",
      vars: {
        KEY: envVar(z.string().optional().pipe(z.string().min(8)), {
          description: "Key.",
          secret: true,
        }),
        URL: envVar(z.string().optional().pipe(z.url()), { description: "URL." }),
        REFINED: envVar(
          z
            .string()
            .optional()
            .refine((v) => v !== undefined, "must be set"),
          { description: "Refined." },
        ),
      },
    });
    expect(problems(c, {})).toEqual([
      ["missing", "P_KEY"],
      ["missing", "P_URL"],
      ["missing", "P_REFINED"],
    ]);
    expect(c.manifest().entries.map((e) => e.requiredIn)).toEqual([[...RUNTIME_MODES]]);
    expect(c.vars().map((v) => v.requiredIn)).toEqual([
      RUNTIME_MODES,
      RUNTIME_MODES,
      RUNTIME_MODES,
    ]);
    expect(c.example()).not.toContain("optional");
    const r = c.load(
      fakeEnvSource({ P_KEY: "long-enough", P_URL: "https://example.com", P_REFINED: "r" }),
    );
    expect(r.ok && [r.value.values.KEY.reveal(), r.value.values.URL]).toEqual([
      "long-enough",
      "https://example.com",
    ]);
  });

  it("reports a schema that took the unset case when declared and refuses it at load, rather than loading undefined", () => {
    let calls = 0;
    const c = defineEnv({
      prefix: "",
      vars: {
        // Impure on purpose: undefined passes when declared and fails afterwards.
        V: envVar(
          z
            .string()
            .optional()
            .refine(() => calls++ === 0),
          { description: "V." },
        ),
      },
    });
    expect(c.vars()[0]?.requiredIn).toEqual([]);
    expect(problems(c, {})).toEqual([["missing", "V"]]);
  });
});

describe("declarations", () => {
  it("refuses a default on a secret, its schema's too, and a group without members", () => {
    expect(
      isInvariantError(
        thrown(() => envVar(z.string(), { description: "x", secret: true, default: "s" })),
      ),
    ).toBe(true);
    for (const schema of [z.string().default("s"), z.string().catch("s")])
      expect(
        isInvariantError(thrown(() => envVar(schema, { description: "x", secret: true }))),
      ).toBe(true);
    expect(isInvariantError(thrown(() => envGroup({ group: "g", vars: {} })))).toBe(true);
  });

  it("refuses a default its own schema refuses, and leaves one it cannot judge", () => {
    const refused = [
      () => envVar(z.coerce.number().int().min(1), { description: "x", default: 0 }),
      () => envVar(z.string().length(1), { description: "x", default: "cc" }),
      () => envVar(z.url(), { description: "x", default: "not a url" }),
    ].map(thrown);
    expect(refused.map(isInvariantError)).toEqual([true, true, true]);
    expect(refused.map((e) => (e instanceof Error ? e.message : ""))).toContain(
      'envVar: the schema of "x" refuses its own default (too_small)',
    );
    // A transform from text takes no list, so it cannot judge a list default; a flag takes no boolean.
    const list = z.string().transform((s) => s.split(","));
    expect(envVar(list, { description: "x", default: ["a"] }).requiredIn).toEqual([]);
    expect(envVar(z.stringbool(), { description: "x", default: false }).requiredIn).toEqual([]);
    expect(
      envVar(z.coerce.number().int().min(1), { description: "x", default: 3000 }).requiredIn,
    ).toEqual([]);
  });

  it("resolves requiredIn: every mode by default, none with a default, as given otherwise", () => {
    expect(envVar(z.string(), { description: "x" }).requiredIn).toEqual([
      "development",
      "test",
      "production",
    ]);
    expect(envVar(z.string(), { description: "x", default: "d" }).requiredIn).toEqual([]);
    expect(envVar(z.string().optional(), { description: "x", secret: true }).requiredIn).toEqual(
      [],
    );
    expect(envVar(z.coerce.string(), { description: "x" }).requiredIn).toHaveLength(3);
    expect(
      envVar(z.string(), { description: "x", requiredIn: ["production", "test"] }).requiredIn,
    ).toEqual(["test", "production"]);
  });
});

describe("formatProblems", () => {
  it("writes one line per problem under a count", () => {
    const r = appEnv.load(fakeEnvSource({ ...DEV_OK, APP_DATABASE_URL: "" }));
    expect(r.ok ? "" : formatProblems(r.error.problems)).toBe(
      "environment invalid: 1 problem\n  missing: APP_DATABASE_URL (or APP_DATABASE_URL_FILE) is required",
    );
  });

  it("heads its text with the failure's message", () => {
    const r = appEnv.load(fakeEnvSource({}));
    expect(r.ok ? "" : formatProblems(r.error.problems).split("\n")[0]).toBe(
      r.ok ? "loaded" : r.error.message,
    );
  });
});

describe("a source of the wrong shape", () => {
  it("is refused with a message that names the EnvSource shape", () => {
    const wrong = [
      { get: (_: string) => undefined },
      { env: {} },
      { readFile: () => ok("") },
      { env: "APP_X=1", readFile: () => ok("") },
      process.env,
      undefined,
    ];
    for (const source of wrong) {
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- a source of the wrong shape is the case
      const e = thrown(() => appEnv.load(source as unknown as EnvSource));
      expect(isInvariantError(e)).toBe(true);
      const message = e instanceof Error ? e.message : "";
      expect(message).toMatch(/EnvSource \{ env, readFile \}/);
      expect(message).toMatch(/processEnvSource\(\)/);
      expect(message).toMatch(/fakeEnvSource/);
    }
  });
});
