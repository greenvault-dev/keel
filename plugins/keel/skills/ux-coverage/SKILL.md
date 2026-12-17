---
name: ux-coverage
description: "Plan and coordinate independent UX reviews of real product journeys across screens, roles, devices and builds. Record evidence, resolve disagreements and recheck findings locally."
version: 0.1.0
---

# Continuous UX coverage

Start with [Keel discovery](../use/SKILL.md). Work at the project root using its installed `node_modules/.bin/keel-ux` or a supplied staged binary. Read `keel docs ux-coverage` for the installed record format and examples. If discovery is absent, use the installed package README. Follow [adoption](../adopt/SKILL.md) when installation is in scope. Never fetch tools automatically.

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
