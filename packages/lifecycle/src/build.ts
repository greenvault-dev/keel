// lifecycle/build (neutral, browser-safe): the build identity shared by /health and the web shell.
// Imports only neutral roots (base, result, zod and env), so browser code may import it.

import { escapeAttribute } from "@keel-kit/base";
import { RUNTIME_MODES, type RuntimeMode } from "@keel-kit/env";
import {
  defineFailures,
  err,
  type FailureOf,
  type Failures,
  invariant,
  ok,
  type Result,
} from "@keel-kit/result";
import { z } from "zod";

export interface BuildInfo {
  version: string;
  commit: string;
  builtAt?: string;
}

/** The fields buildInfo requires in production. */
export const BUILD_FIELDS = ["commit", "version"] as const;
export type BuildField = (typeof BUILD_FIELDS)[number];

export const BuildFailures: Failures<{ build_unknown: { fields: BuildField[] } }> = defineFailures({
  build_unknown: z.object({ fields: z.array(z.enum(BUILD_FIELDS)) }),
});
/** buildInfo's refusal in production; names every unknown field. */
export type BuildUnknown = FailureOf<typeof BuildFailures>;

export interface BuildVarNames {
  readonly commit?: string;
  readonly version?: string;
  readonly builtAt?: string;
}

/** The variable names buildInfo reads where the app passes none. */
export const DEFAULT_BUILD_VARS: Readonly<Required<BuildVarNames>> = Object.freeze({
  commit: "BUILD_COMMIT",
  version: "BUILD_VERSION",
  builtAt: "BUILD_TIME",
});

/** What a field reads outside production while its variable is unset. */
export const UNKNOWN_BUILD_VALUE = "unknown";

const valueOf = (raw: string | undefined): string | undefined => {
  const v = raw?.trim();
  return v === undefined || v === "" || v.toLowerCase() === UNKNOWN_BUILD_VALUE ? undefined : v;
};

/**
 * Reads the build identity from an environment record. Values are trimmed. An unset, empty or "unknown"
 * (in any case) commit or version is build_unknown in production, naming every such field; elsewhere it reads
 * "unknown". builtAt is optional in every mode and left out while unset. A mode outside RUNTIME_MODES
 * (a "staging" from plain JavaScript) is an invariant error rather than a quiet non-production read.
 */
export function buildInfo(
  env: Readonly<Record<string, string | undefined>>,
  mode: RuntimeMode,
  names?: BuildVarNames,
): Result<BuildInfo, BuildUnknown> {
  invariant(
    RUNTIME_MODES.some((m) => m === mode),
    `buildInfo: mode must be one of ${RUNTIME_MODES.join(", ")}; got ${JSON.stringify(mode)}`,
  );
  const vars = { ...DEFAULT_BUILD_VARS, ...names };
  const read = { commit: valueOf(env[vars.commit]), version: valueOf(env[vars.version]) };
  const builtAt = valueOf(env[vars.builtAt]);
  if (mode === "production") {
    const fields = BUILD_FIELDS.filter((f) => read[f] === undefined);
    if (fields.length > 0) {
      const named = fields.map((f) => `${f} (${vars[f]})`).join(", ");
      return err(
        BuildFailures.make(
          "build_unknown",
          `the build identity is unknown in production: ${named}`,
          {
            fields,
          },
        ),
      );
    }
  }
  const info: BuildInfo = {
    version: read.version ?? UNKNOWN_BUILD_VALUE,
    commit: read.commit ?? UNKNOWN_BUILD_VALUE,
  };
  if (builtAt !== undefined) info.builtAt = builtAt;
  return ok(info);
}

/** The name of the meta tag that carries the commit into the web shell. */
export const BUILD_META_NAME = "build-commit";

/** `<meta name="build-commit" content="…">`, the commit HTML-escaped: the same string /health reports. */
export function buildMetaTag(b: BuildInfo): string {
  return `<meta name="${BUILD_META_NAME}" content="${escapeAttribute(b.commit)}">`;
}
