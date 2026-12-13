// keel's whole-tree guard, run by node-gate's keel-guard step: the leak rule over every tracked file. CI passes no
// terms to that step (they reach only the leak job), so the generic classes run there; a developer's .leak-terms or
// a KEEL_LEAK_TERMS value adds the terms locally.
import { fileURLToPath } from "node:url";
import type { GuardConfig } from "@keel-kit/guards";
import { LEAK_TERMS_ENV, leakPlant, leakRule, loadLeakTerms } from "@keel-kit/guards/leak";

const termsFile = fileURLToPath(new URL(".leak-terms", import.meta.url));
const fromEnv = process.env[LEAK_TERMS_ENV];
const terms = loadLeakTerms(
  { env: fromEnv, file: termsFile },
  { required: false, minBrandTerms: fromEnv === undefined || fromEnv === "" ? 0 : 1 },
);
if (!terms.ok) throw new Error(`leak terms unusable: ${terms.error.kind}`);

export default {
  root: ".",
  include: ["**/*"],
  exclude: [".leak-terms"],
  files: "git",
  rules: [leakRule(terms.value)],
  minFiles: 500,
  plants: { leak: leakPlant() },
} satisfies GuardConfig;
