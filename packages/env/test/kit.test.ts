// The conformance kit must be able to fail: each case runs here against a contract broken in the one way it
// guards, and must report a failure.
import { isDeepStrictEqual } from "node:util";
import type { CaseContext } from "@keel-kit/contract-kit";
import { err, ok } from "@keel-kit/result";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import {
  defineEnv,
  type EnvContract,
  type EnvShape,
  type EnvVarInfo,
  envVar,
  type Loaded,
} from "../src/index.ts";
import { type EnvContractSubject, envContractContract } from "../src/testing.ts";
import { appEnv, validEnv } from "./fixtures/app-env.ts";
import { rejectingErrorEnv, throwingErrorEnv } from "./fixtures/guard-env.ts";
import { promiseEnv } from "./fixtures/promise-env.ts";

type AnyEnvContract = EnvContract<EnvShape>;

const VALID = { ...validEnv.base, ...validEnv.mail("APP_MAIL_") };

/** The labels of every failed check when one case of the kit runs against a subject. */
async function failures(caseName: string, subject: EnvContractSubject): Promise<string[]> {
  const c = envContractContract.cases.find((x) => x.name.startsWith(caseName));
  if (c === undefined) throw new Error(`no case ${caseName}`);
  const failed: string[] = [];
  const ctx: CaseContext = {
    signal: new AbortController().signal,
    onCleanup: () => undefined,
    equal(actual, expected, label) {
      if (!isDeepStrictEqual(actual, expected)) failed.push(label ?? "equal");
    },
  };
  await c.run(subject, ctx);
  return failed;
}

/** appEnv with its load, its loaded values or its vars() changed. */
function broken(o: {
  problems?: (kind: string) => boolean;
  loaded?: (l: Loaded<EnvShape>) => Loaded<EnvShape>;
  vars?: (v: EnvVarInfo) => EnvVarInfo;
}): AnyEnvContract {
  const c: AnyEnvContract = appEnv;
  return {
    prefix: c.prefix,
    load(source) {
      const r = c.load(source);
      const { loaded, problems: keep } = o;
      if (r.ok) return loaded === undefined ? r : ok(loaded(r.value));
      if (keep === undefined) return r;
      return err({ ...r.error, problems: r.error.problems.filter((p) => keep(p.kind)) });
    },
    example: () => c.example(),
    manifest: () => c.manifest(),
    merge: (other) => c.merge(other),
    vars: () => (o.vars === undefined ? c.vars() : c.vars().map(o.vars)),
  };
}

/** A loaded Secret's plain value; anything else as it is. */
const reveal = (v: unknown): unknown =>
  typeof v === "object" && v !== null && "reveal" in v && typeof v.reveal === "function"
    ? Reflect.apply(v.reveal, v, [])
    : v;

const NONE = "an envOneOf with no group set";
const LOADED = "a loaded contract wraps every secret";

describe("the env-contract kit", () => {
  it("passes the sample contract, so a failure below is the break and not the harness", async () => {
    expect(await failures(NONE, { contract: appEnv })).toEqual([]);
    expect(await failures(LOADED, { contract: appEnv, validEnv: VALID })).toEqual([]);
  });

  it("fails a contract that never reports none_of_required", async () => {
    const c = broken({ problems: (kind) => kind !== "none_of_required" });
    expect(await failures(NONE, { contract: c })).toContain("none_of_required for mail transport");
  });

  it("fails a contract that reports none_of_required for an optional envOneOf", async () => {
    const c = broken({ vars: (v) => ({ ...v, oneOfRequired: false }) });
    expect(await failures(NONE, { contract: c })).toContain(
      "mail transport is optional: no none_of_required",
    );
  });

  it("fails a contract whose secretValues() misses a secret", async () => {
    const c = broken({ loaded: (l) => ({ ...l, secretValues: () => [] }) });
    const failed = await failures(LOADED, { contract: c, validEnv: VALID });
    expect(failed).toContain("direct (outbox): secretValues()");
    expect(failed).toContain("file (smtp): secretValues()");
  });

  it("fails a contract that loads a secret as its plain value", async () => {
    const c = broken({
      loaded: (l) => ({
        ...l,
        values: Object.fromEntries(Object.entries(l.values).map(([k, v]) => [k, reveal(v)])),
      }),
    });
    expect(await failures(LOADED, { contract: c, validEnv: VALID })).toContain(
      "direct (outbox): no secret in the serialised values",
    );
  });

  it("points at validEnv for a secret whose schema rejects the kit's own value", async () => {
    const c = defineEnv({
      prefix: "K_",
      vars: {
        DATABASE_URL: envVar(z.string().startsWith("postgres://"), {
          description: "Database URL.",
          secret: true,
        }),
      },
    });
    expect(await failures(LOADED, { contract: c })).toContain(
      "direct: loads; the schema of secret K_DATABASE_URL rejects the kit's own value; give validEnv a value it accepts, found nowhere else",
    );
    expect(
      await failures(LOADED, {
        contract: c,
        validEnv: { K_DATABASE_URL: "postgres://db.example.com/kit" },
      }),
    ).toEqual([]);
  });

  it("says when the value validEnv gives a secret is the one its schema rejects", async () => {
    const c = defineEnv({
      prefix: "K_",
      vars: {
        DATABASE_URL: envVar(z.string().startsWith("postgres://"), {
          description: "Database URL.",
          secret: true,
        }),
      },
    });
    const failed = await failures(LOADED, {
      contract: c,
      validEnv: { K_DATABASE_URL: "http://db.example.com/kit" },
    });
    expect(failed).toContain(
      "direct: loads; the schema of secret K_DATABASE_URL rejects the value validEnv gives; give one it accepts, found nowhere else",
    );
    expect(failed.join("\n")).not.toContain("kit's own value");
  });

  it("names a schema that returns a promise as the cause, not the kit's value", async () => {
    const failed = await failures(LOADED, { contract: promiseEnv });
    expect(failed).toContain(
      "direct: loads; the schema of P_CREDS, P_TOKEN returned a promise; env schemas must be synchronous; the schema of secret P_TRIMMED rejects the kit's own value; give validEnv a value it accepts, found nowhere else",
    );
  });

  it("runs every case over a secret whose error function throws or rejects, and shows no value", async () => {
    for (const contract of [throwingErrorEnv, rejectingErrorEnv]) {
      const subject = { contract, validEnv: { H_NAME: "n".repeat(99) } };
      const labels: string[] = [];
      for (const c of envContractContract.cases) labels.push(...(await failures(c.name, subject)));
      expect(labels.join("\n")).not.toContain("keel-env-canary");
    }
  });

  it("fails, rather than skips, a contract it cannot load", async () => {
    expect(await failures(LOADED, { contract: appEnv })).toContain(
      "direct (outbox): loads; pass validEnv with a value for every non-secret variable",
    );
  });
});
