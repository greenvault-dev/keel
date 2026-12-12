// The check every repository that consumes keel runs. It reads pnpm and npm files, workflows and
// Dockerfiles under the repository root, and needs no network.

import { err, ok, type Result } from "@keel-kit/result";
import { z } from "zod";
import { CHECKS } from "./checks.ts";
import { type ConsumerCheckFailure, ConsumerCheckFailures } from "./failures.ts";
import { loadRepo } from "./repo.ts";
import { KEEL_SCOPE } from "./scope.ts";

export {
  type ActionPinFinding,
  type ActionPinsReport,
  checkActionPins,
} from "./action-pins.ts";
export { type ConsumerCheckFailure, ConsumerCheckFailures } from "./failures.ts";
export type { TextFile } from "./repo.ts";
export { KEEL_SCOPE } from "./scope.ts";

export const CONSUMER_CHECKS = [
  "no-local-links",
  "exact-pins",
  "pnpm-settings",
  "node-pins",
  "action-pins",
  "image-pins",
  "deploy-preconditions",
  "adoption-file",
  "link-state",
] as const;
export type ConsumerCheckId = (typeof CONSUMER_CHECKS)[number];

export interface CheckFinding {
  readonly check: ConsumerCheckId;
  /** A repository-relative path, with ":<line>" or a key path where one helps. */
  readonly where: string;
  readonly message: string;
}

/** .keel/check.json, optional. */
export interface ConsumerConfig {
  /** The npm scopes whose packages are held to keel's rules. Default: keel's own scope. */
  readonly scopes: readonly string[];
  /** Images that must carry one digest across the listed files; pattern is the image name, matched literally. */
  readonly pinnedImages?: readonly { pattern: string; files: readonly string[] }[];
}

export const CONSUMER_CONFIG_FILE = ".keel/check.json";

export const consumerConfigSchema: z.ZodType<ConsumerConfig> = z.strictObject({
  scopes: z
    .array(z.string().regex(/^@[a-z0-9][a-z0-9._-]*$/, "an npm scope such as @name"))
    .min(1)
    .default([KEEL_SCOPE]),
  pinnedImages: z
    .array(
      z.strictObject({
        pattern: z.string().min(1),
        files: z.array(z.string().min(1)).min(1),
      }),
    )
    .exactOptional(),
});

function readConfig(text: string | undefined): Result<ConsumerConfig, ConsumerCheckFailure> {
  const path = CONSUMER_CONFIG_FILE;
  let json: unknown = {};
  if (text !== undefined) {
    try {
      json = JSON.parse(text);
    } catch (e) {
      return err(
        ConsumerCheckFailures.make("unreadable", `cannot read ${path}`, {
          path,
          reason: e instanceof Error ? e.message : "invalid JSON",
        }),
      );
    }
  }
  const parsed = consumerConfigSchema.safeParse(json);
  if (parsed.success) return ok(parsed.data);
  return err(
    ConsumerCheckFailures.make("invalid_config", `${path} is not a valid configuration`, {
      path,
      issues: parsed.error.issues.map((i) => `${i.path.join(".") || "(root)"}: ${i.message}`),
    }),
  );
}

/**
 * Runs every check over the repository at root. Findings come in the order of CONSUMER_CHECKS.
 * A failure means the repository could not be judged: no root package.json, a file that exists but
 * cannot be read or parsed, or an invalid .keel/check.json.
 */
export function checkConsumer(
  root: string,
): Promise<Result<readonly CheckFinding[], ConsumerCheckFailure>> {
  const repo = loadRepo(root);
  if (!repo.ok) return Promise.resolve(repo);
  const configText = repo.value.text(CONSUMER_CONFIG_FILE);
  if (!configText.ok) return Promise.resolve(configText);
  const config = readConfig(configText.value);
  if (!config.ok) return Promise.resolve(config);
  const findings: CheckFinding[] = [];
  for (const id of CONSUMER_CHECKS) {
    const found = CHECKS[id](repo.value, config.value);
    if (!found.ok) return Promise.resolve(found);
    findings.push(...found.value);
  }
  return Promise.resolve(ok(findings));
}
