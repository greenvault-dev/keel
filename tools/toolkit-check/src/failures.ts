import { defineFailures, type FailureOf, type Failures } from "@keel-kit/result";
import { z } from "zod";

/**
 * Why checkToolkit could not judge a workspace at all: no workspace file, or a root file every check needs
 * (the package map, the publisher file) is missing, unreadable or invalid. A rule broken inside a package is a
 * finding instead.
 */
export const ToolkitCheckFailures: Failures<{
  not_workspace: { root: string };
  unreadable: { path: string; reason: string };
  invalid: { path: string; issues: string[] };
}> = defineFailures({
  not_workspace: z.object({ root: z.string() }),
  unreadable: z.object({ path: z.string(), reason: z.string() }),
  invalid: z.object({ path: z.string(), issues: z.array(z.string()) }),
});
export type ToolkitCheckFailure = FailureOf<typeof ToolkitCheckFailures>;

/**
 * Why a registry read failed. A package the registry does not know is not a failure: it has no published
 * baseline.
 */
export const RegistryFailures: Failures<{
  unreachable: { name: string; reason: string };
  bad_response: { name: string; status: number };
  bad_document: { name: string; issues: string[] };
}> = defineFailures({
  unreachable: z.object({ name: z.string(), reason: z.string() }),
  bad_response: z.object({ name: z.string(), status: z.number() }),
  bad_document: z.object({ name: z.string(), issues: z.array(z.string()) }),
});
export type RegistryFailure = FailureOf<typeof RegistryFailures>;
