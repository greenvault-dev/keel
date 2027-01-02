# Keel for Claude Code and Codex

Install the plugin from the Keel marketplace in each client you use. Both clients read the same skills. The plugin contains guidance only. It runs no hooks and installs no application dependencies.

## Claude Code

```sh
claude plugin marketplace add greenvault-dev/keel
claude plugin install keel@keel
```

## Codex

```sh
codex plugin marketplace add greenvault-dev/keel
codex plugin add keel@keel
```

For a local trial, replace `greenvault-dev/keel` with the path to the checkout root in the marketplace command. Start a fresh session in your application and look for `keel:use` in the skill list.

## Use in a project

Add the [project rule](skills/adopt/references/project-rule.md) to the instructions your clients read. The plugin needs nothing else: [keel:use](skills/use/SKILL.md) holds the whole package index and [keel:ui](skills/ui/SKILL.md) the whole component list.

Try asking, “Staff should sign in with a fingerprint. How would you build that here?” The agent should name a package before it plans its own. [Adoption](skills/adopt/SKILL.md) covers adding dependencies and verifying the consumer. For a specific task, see [native apps and devices](skills/native/SKILL.md), [agent integrations](skills/agents/SKILL.md) or [extending the toolkit](skills/extend/SKILL.md).

## Match guidance to the installation

The marketplace version identifies the plugin bundle shared by both clients. Skills follow each installed package independently. For example, in the workspace that runs UX coverage, compare the installed package, the binary and the package described by discovery.

```sh
node_modules/.bin/keel adoption ux-coverage --json
node_modules/.bin/keel-ux --version
node_modules/.bin/keel describe ux-coverage --json
```

The adoption row's `version` comes from the installed manifest and is null when the package is missing. The binary prints its own package version. The `version` in `describe` belongs to the bundled reference that supplies `keel docs` and `keel examples`. If they disagree, check which binary the project runs and use its matching README and command help.

## Review product journeys

Try asking, “Which journeys still need a review after this change?” The [UX coverage skill](skills/ux-coverage/SKILL.md) uses the project catalogue, independent runtime observations and a local dashboard. It can compare selected journeys and interactions across reference products and preserve reasons for design decisions. Reviewers can submit linked actions in batches and inspect peer results in a single offline report.

## Create a theme

Try asking, “Give my app a calm teal theme with warm cards and chart lines that are easy to tell apart. Show it on phone and desktop.” The [theme skill](skills/theme/SKILL.md) guides the agent through the installed toolkit, a local preview and validation. Generation runs in Keel. The skill needs no model service of its own.

For an existing installation, refresh the marketplace and the plugin in your client. Start a new session and check for `keel:theme`.
