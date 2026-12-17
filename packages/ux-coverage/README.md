# @keel-kit/ux-coverage

## Purpose

Coordinate independent reviews of real journeys across builds and worktrees. A project owns its catalogue, observations and issue links. Reviewers operate the product themselves. The local dashboard reads their records and never uploads evidence.

## Install

Use a development dependency. Pin exact versions of `@keel-kit/ux-coverage`, `@keel-kit/base`, `@keel-kit/file-store`, `@keel-kit/file-lock`, `@keel-kit/log`, `@keel-kit/result` and Zod 4. Before release use a supplied staged installation as described in [consumer-check](../consumer-check/README.md). Keep the temporary registry and its lockfile in an isolated workspace. The dashboard ships prebuilt.

## API

Run from the project root. Add `--dir relative/path` to any command to choose a different directory.

```sh
pnpm exec keel-ux init
pnpm exec keel-ux check
pnpm exec keel-ux dashboard
```

Open the printed local address. Refresh after recording or merging. Filter by journey, screen, role, device, build, status, findings or conflicts. A build match finds variants with that build in their history. Status always describes the current evidence. Stop the host with Ctrl-C.

### Catalogue

Edit `docs/ux/catalogue.json` before assigning work. Each journey needs a stable ID and a goal. Declare only meaningful combinations. A screen can participate in several journeys.

```json
{
  "v": 1,
  "journeys": [{ "id": "search", "goal": "Find a saved item and open it" }],
  "variants": [{
    "id": "search-reader-desktop", "journey": "search", "role": "reader",
    "device": "desktop", "screens": ["library", "details"], "watch": ["src/library"]
  }]
}
```

IDs start with a letter or digit and use letters, digits, dot, dash or underscore. For a changed goal, role, device or screen sequence, keep the old definition with `retired: true` on its variant and add a new ID. Retired variants leave active coverage totals. Their history and outstanding findings remain available.

### Record a review

Append one JSON action at a time. Use `-` for standard input. Each command returns a complete record with an ID. These commands illustrate the format with fictional observations.

```sh
pnpm exec keel-ux record search-reader-desktop '{"kind":"assign","reviewer":"reader-a","build":"r1","summary":"Find a saved item from the library."}'
pnpm exec keel-ux report
```

Give the reviewer the goal and access limits. Capture a durable summary of what happened. Use the actual assignment ID in place of `assignment-id` below. An independent review has no `replaces` unless it completes an assignment or explicitly revisits named records.

```json
{
  "kind": "review", "reviewer": "reader-a", "build": "r1", "runtime": "desktop browser",
  "screens": ["library", "details"], "outcome": "verified", "taskResult": "succeeded",
  "summary": "Opened the saved item after trying a second search.",
  "friction": ["The title alone did not distinguish the two results."],
  "comparisons": ["The previous build showed a preview."],
  "evidence": ["artifacts/search.png"], "replaces": ["assignment-id"]
}
```

A review always includes build, runtime, screens actually reached, coverage outcome and summary. Use `verified` for direct observation of the full journey, `partial` for a gap and `blocked` for missing access or another obstacle. An empty screen list is possible when blocked. Record task success or failure separately with `taskResult`. Friction, comparisons, evidence and links to previous records are optional. Keep only sanitized project-relative references or credential-free HTTPS links. Screenshots may expire. The tool never opens referenced files or fetches URLs.

### Follow up

Every action has a kind, reviewer alias and summary. Use these additional fields.

| Kind | Fields and effect |
| --- | --- |
| assign | `build` starts a review. A review names the assignment in `replaces` to finish it. |
| change | `build` flags a relevant change for revisit. A review names that change and any reassessed coverage in `replaces`. |
| resolve | After human adjudication, list competing review or resolution IDs in `replaces`, name one of them in `keep` and explain the choice. |
| finding | `review` names the observation. The new record ID identifies the open finding. Add an optional HTTPS `issue` link. |
| recheck | `finding` identifies the original finding, `review` names a different review and `outcome` is `fixed` or `open`. Put the finding ID in `replaces` the first time, then the current finding state IDs. An updated `issue` is optional. |

```sh
pnpm exec keel-ux affected src/library/search.ts
pnpm exec keel-ux changed r2 coordinator src/library/search.ts
pnpm exec keel-ux report
```

Pass changed project-relative paths from a known revision range. Watch entries match a file or directory boundary. The first command previews affected variants. The second appends one change per match and prints each completed write. For changes outside those paths, record a change directly. A build number alone says nothing about impact.

The report lists each variant's current coverage record IDs under `heads` and each finding's current states under its own `heads`. Keep unrelated concurrent records. Disagreement on coverage or task success requires revisit. Unresolved change records also require revisit, followed in precedence by outstanding assignments, the observed coverage outcome and finally unassessed. Conflicting rechecks leave the finding open. A verified variant may have open findings.

`check` validates data integrity. Open findings and conflicts are work to review and do not invalidate the files. Invalid input exits 1, unreadable input or usage errors exit 2. Restore damaged records from version control and append corrections. Commit the catalogue and record files together in the project. Exclude raw artifacts.

## Seams

The neutral root exports `parseCatalogue`, `parseEntry`, `coverage`, `reportFor`, `matchesChange`, `scopeOf` and their types. The Node entry exposes `initialize`, `appendRecord` and `readCoverage`. It accepts a project root and uses the clock and ID source from base. No new injected seam.

## Testing

Run `pnpm exec vitest run packages/ux-coverage/test` in the toolkit. For acceptance use an installed copy and independent reviewers in a running product. Include friction, access limits and the exact build observed.

## Lessons

A shared checklist loses parallel observations. Each versioned record lives in a separate create-only file whose name includes a content digest. An explicit link determines which observation a recheck addresses. The report can be rebuilt in any merge order, even when reviewer clocks disagree. Git history remains the recovery source for deleted files.
