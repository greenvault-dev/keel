---
name: ui
description: "Find an existing Keel component, theme, token or motion primitive before designing or reviewing UI."
---

# UI primitives

Start with [keel:use](../use/SKILL.md). Run `keel components`, then `keel component <id>` with the returned ID. Compare state, interaction and accessibility requirements with the contract. Verify the target renderer actually exports it and run `keel examples <id>`. Compose supported primitives and apply the project's theme and motion settings. Route gaps in the contract or renderer through `keel:extend`. Leave design and verification to the project's UI workflow.

For SwiftUI or Jetpack Compose, use [Keel native](../native/SKILL.md).

For conversation design, run `keel docs chat-ui` and read “Choose the message layout”. Identify who speaks in the room and how each turn should read. Check the renderer’s support for those layouts and for non-gesture access to message actions.

For theme creation, palette generation or Theme Studio exports, use [Keel theme](../theme/SKILL.md).
