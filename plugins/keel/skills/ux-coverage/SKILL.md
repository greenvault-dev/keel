---
name: ux-coverage
description: "Plan and coordinate independent UX reviews of real product journeys across screens, roles, devices and builds. Compare selected areas and interactions across reference products, resolve disagreements and recheck findings locally."
---

# Continuous UX coverage

Start with [Keel discovery](../use/SKILL.md). Work at the project root using its installed `node_modules/.bin/keel-ux` or a supplied staged binary. Check `keel-ux --version` against `@keel-kit/ux-coverage`. Use the README and `--help` for that binary's version to verify the record format and supported commands before recording reviews. Follow [adoption](../adopt/SKILL.md) when installation is in scope. Never fetch tools automatically.

## Coordinate

1. Ask what a person is trying to accomplish. Read project decisions and the existing catalogue. When starting from scratch, `keel-ux init` creates a sample under `docs/ux`. Replace the sample with agreed goals, stable IDs, screens and meaningful role/device variants before recording. Use `--dir` consistently for a project-specific location. Keep a single coordinator for catalogue edits.
2. Run `keel-ux check` and inspect `keel-ux report`. Prioritize gaps and friction with the person directing the review. Pass changed project paths to `affected`, confirm the impact, then use `changed` or record individual changes for relevant variants. Consider shared components and data changes outside watched paths.
3. Give independent reviewers a goal, entry point, build, role, device, boundaries and evidence request. Record each assignment separately. Share the catalogue and assignment records with each worktree. Leave the path through the product open. Keep earlier conclusions out of a fresh review.

## Explore

Operate the real product in an authorized runtime. React to what appears one interaction at a time. Follow the journey across screens. Use synthetic data and approved labs. Do not send messages, use real accounts, deploy or incur charges without permission. Separate desktop, emulation, simulator, installed builds and hardware evidence. Missing access stays blocked or partial.

Append an action using `keel-ux record <variant> -` with JSON on stdin. Name the assignment in the review's `replaces`. Keep the returned ID. Capture the build, reviewer alias, actual runtime, visited screens, task result, coverage outcome and a durable summary. Include wrong turns and workarounds even when the task succeeds. Compare like-for-like observations only. Keep raw artifacts in project scratch. Never record secrets, credentials or sensitive content. Evidence links may expire.

## Consolidate and iterate

Merge the new record files, validate again and open `keel-ux dashboard` locally. Compare independent observations, outstanding assignments and uncovered variants. Review the evidence yourself. A conflict stays visible until a human chooses which review to keep with a reason or directs a fresh linked review. Times never settle disagreements.

Record each actionable finding against its review. Keep product issues and comparison data with the project. Link issues only under the project's permissions. After fixes, revisit the affected journey on the new build and link the relevant coverage IDs. Recheck each finding separately against the new observation, naming its current finding IDs in `replaces`. Preserve the original records even if the result changes.

Finish the integrated work with fresh, open-ended acceptance by someone without implementation context. Report direct evidence, remaining gaps, disagreements and open findings separately. Coverage describes what was assessed. It cannot certify usability on its own.

## Compare selected experiences

Ask which part of the experience matters, for whom and what a good outcome looks like. A reference can inform a single interaction. A goal can use several references, or none. Keep names, mappings, evidence and decisions in the reviewing project. Use only authorized environments. Do not fetch reference apps, open private links or sign in based on catalogue content.

1. Check the installed guide for comparison support. Preserve the existing product catalogue. Use `keel-ux init --reference <id>` once per relevant edition and `keel-ux init-comparisons` once for the project. Replace sample data before assigning work. Keep reference catalogues small. Map only the paths worth studying in `comparisons.json` with `area`, `journey` or `interaction` scope. Default to supplementing existing references. Use explicit overrides for narrower exceptions. Track transitions between areas as product goals in their own right.
2. Give independent reviewers the same outcome, comparable roles and synthetic starting conditions. Keep the route open and each side's results private until consolidation. Use the ordinary review workflow with `--reference <id>` on the reference side. Observe both products directly where permitted. Capture the edition and build or dated hosted runtime, input method, permission limits, recovery, continuity and actual results. Separate observed behavior from documentation, recollection and unavailable access. An inaccessible feature remains unknown.
3. For each dimension, explain which observations are comparable. For example, different sample data may still let you compare whether a selection survives a return. Record dates independently. Use `keel-ux compare <mapping> <dimension> -` with an `assess` action linking the review IDs. Report gaps as insufficient. Never infer absence or superiority from missing evidence. Explore discoveries in both directions and propose relevant unmapped goals to the coordinator.
4. Ask the owner to settle differences. Record a separate `decide` action with the intended user outcome, rationale and any linked product findings. A reference can teach a principle while the project keeps its own interaction. Never infer a decision from a verdict. Inspect the Comparisons view, including disagreements and reasons to revisit.
5. Flag relevant external changes on the reference variant. Revisit decisions with a fresh product observation and an assessment linking the decision in `recheck` and the earlier assessment in `replaces`. Recheck product findings separately. Report unresolved evidence gaps alongside improvements and deliberate differences. Never treat a reference coverage percentage as a quality score.

## Bring a review round together

Check the installed command help for batch and offline support. Keep labels separate from the stable IDs reviewers use. Group journeys by area and reuse variant templates when only the device varies. Use a catalogue label for each peer. The product and reference sides of a mapping identify which records to link. Neither has a higher rank.

Have each reviewer return an independent batch with a distinct ID, dated observations and local keys following the installed example. Include actual access limits, task result and priority for actionable findings. Preview each with `keel-ux import - --dry-run` and inspect the links. Apply the same input without the flag, one batch at a time in each checkout. Keep receipts for later references. Preserve disagreements until adjudicated.

Open Peers for the combined totals, then inspect each catalogue and its areas. For a single catalogue start with the variant breakdown. Distinguish failures on fully observed journeys from access gaps. Filter comparisons by evidence, decision, dispute and freshness together. Revisit affected assessments even when a decision exists.

Use `keel-ux check --check-evidence` to identify unavailable local artifacts. Export a private filterable snapshot with `keel-ux export review.html` if needed. The file contains the entire record history and links. Review the content and permissions before sharing. Only select sanitized local images with explicit permission. An embedded image includes its original bytes and metadata. Never upload the report by default.
