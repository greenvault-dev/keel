# Passage fixture · v1

Bundle [passage.json](passage.json) directly from `../shared/passage.json` in each phone prototype. The conversation, calendar decision and replies are synthetic and local. The comparison leaves navigation, controls, gestures and accessibility presentation to each platform. It makes no renderer or migration decision.

## Reading the conversation

Decode UTF-8 JSON, require integer `version` 1 and ignore unfamiliar fields. Use `title` for the conversation. Generate `count` messages in ascending order with signed integer IDs from 0 through 1999. For historical ID `i`, use `templates[((i % n) + n) % n]` where `n = templates.length`. This yields a positive or zero slot even for negative IDs. The 20 templates repeat to keep the bundle small. Each supplies an `author` and Markdown `text`. “You” marks outgoing messages. The final rows include inline code, a fenced text block and bold text.

| Action key | Local effect |
| --- | --- |
| `older` | Prepend `pageSize` rows immediately before the oldest ID. The first page runs from −100 through −1. Preserve the visible message ID and its offset. |
| `send` | Append the entered text as “You”. |
| `stream` | Append one row from `reply.author`. Concatenate `reply.chunks` verbatim, in order, at `reply.intervalMs` intervals. Keep the reader’s place when away from the end. |
| `save`, `unsave` | Toggle membership in a set keyed by message ID. Offer an accessible equivalent to swiping. |
| `approve`, `decline` | Show `approval.title` and `approval.detail` in the sheet. Record the chosen result locally. Dismissing an undecided sheet leaves it pending. |

Each entry in `actions` supplies a `label` and a completion `outcome`. Allocate one fresh ID per append, starting at `count`. Keep that ID through all chunks even when another send interleaves. The repeating template rule applies only to initial and prepended history. The reply interval defines a synthetic workload and is independent of animation preferences.

## Shared identity

`themes.light` and `themes.dark` select the phone values of [Paper](../../../packages/theme/src/fixtures.ts) through [nativeThemeFile](../../../packages/theme/src/native.ts). The native apps hand `themes` to KeelTheme. Use `colors` and `status` as sRGB hex. Pair `fg` with `bg`, and `accent-ink` with `accent-fill`. The `text`, `radius`, `space` and `size` values use logical units. Text weights are strings. Respect system text scaling and reduced motion.

`reference` is optional comparison material. [UI contracts](../../../packages/ui-contracts/src/primitives.ts) supply the primitive and content IDs and minimum hit targets. [Icons](../../../packages/icons/src/index.ts) supply three glyphs on a 24-unit grid. [Motion fixtures](../../../packages/motion/src/fixtures.ts) supply two sheet release cases and two row swipe traces. Compare release arguments with expected results, or replay swipe events from idle using the supplied geometry and compare phases and effects to four decimal places. These samples describe Keel’s kernel. They establish neither full conformance nor device performance.

## Checking and regenerating

From the repository root with the locked workspace dependencies installed, check the contract and compare the committed JSON with the current sources.

```sh
pnpm exec node --conditions=keel-source examples/native-comparison/shared/generate.ts
```

Edit [generate.ts](generate.ts) for scenario changes. Regenerate after an intentional change to the scenario or its owners, then run the check above. Coordinate incompatible changes with all readers and increment the version.

```sh
pnpm exec node --conditions=keel-source examples/native-comparison/shared/generate.ts --write
pnpm exec biome format --write examples/native-comparison/shared/passage.json
```
