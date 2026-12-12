---
"@keel-kit/toolkit-check": minor
---

toolkit-check now runs keel's gate, `pnpm check`, and adds `--changed`: typecheck and test cover only the
packages changed since the base ref and the packages that depend on them, while dedupe, lint, format, build and
toolkit still run over the repository. A change outside the packages covers every package, except documents,
pending changesets and root Markdown. `--step` runs single steps and `--base` names the ref, which
check:toolkit then measures from too. Pull requests run the gate with `--changed`; the merge queue and `main`
cover every package.

A renamed file now counts as a change at both of its paths, for the gate's scope and for changeset-present: a
file moved out of a package used to count only where it arrived.
