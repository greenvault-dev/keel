// The release's leak scan: keel-guard with this config scans every file in the repository, and with --tarballs and
// --commits the packed tarballs and the commit messages, with the terms from KEEL_LEAK_TERMS. release.yml runs it
// through this package, which depends on guards, so the scan needs nothing at the repository root. Like the leak job
// in ci.yml, it leaves no file out.
import type { GuardConfig } from "@keel-kit/guards";
import { LEAK_TERMS_ENV, leakPlant, leakRule, loadLeakTerms } from "@keel-kit/guards/leak";

const terms = loadLeakTerms(
  { env: process.env[LEAK_TERMS_ENV] },
  { required: true, minBrandTerms: 1 },
);
if (!terms.ok) throw new Error(`leak terms unusable: ${terms.error.kind}`);

export default {
  root: "../../..",
  include: ["**/*"],
  files: "git",
  rules: [leakRule(terms.value)],
  minFiles: 500,
  plants: { leak: leakPlant() },
} satisfies GuardConfig;
