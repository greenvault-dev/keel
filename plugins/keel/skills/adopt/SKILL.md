---
name: adopt
description: "Introduce Keel in a new project or migrate an existing project incrementally. Includes a project rule template and consumer checks."
version: 0.1.0
---

# Adopt in a consumer

Start with [keel:use](../use/SKILL.md). Compare current imports and owners with the proposed change. Agree the boundary, behavior changes and rollback before migration. Move the relevant callers together.

Read `keel docs consumer-check` for the adoption schema and checks. Pin approved packages exactly, update the lockfile and record direct scoped dependencies in `.keel/adoption.json`. Preserve unrelated decisions. Use the [project rule template](references/project-rule.md) in the project's shared instructions when in scope.

For unpublished work use the supplied local installation for proof. Keep temporary links and machine paths out of commits. Run the installed `keel-check` at the consumer root and verify the affected workflow. Report missing checks.
