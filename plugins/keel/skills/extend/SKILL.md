---
name: extend
description: "Assess a missing shared capability, widen a Keel owner or propose a new package without duplicating an existing contract."
version: 0.1.0
---

# Extend the owner

Start with [keel:use](../use/SKILL.md). Identify the smallest missing behavior and the consumers that need it. Check existing extension points and prefer widening the responsible package. Keep project-specific policy in the consumer.

For authorized toolkit changes read its contributor instructions, architecture and domain design. Respect layer boundaries. Update public exports, examples and contract checks at source, rebuild discovery and verify the result from a consumer. Otherwise report the upstream gap and a scoped local option. Never patch installed files.
