# Keel for Claude Code and Codex

Install the plugin from the Keel marketplace in each client you use. Both clients read the same six skills. The plugin contains guidance only. It runs no hooks and installs no application dependencies.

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

Add the [project rule](skills/adopt/references/project-rule.md) to the shared instructions your clients read. For offline search, supply the `@keel-kit/discovery` CLI in the consumer. It can come from a staged installation before publication. Run `node_modules/.bin/keel search passkey` from the consumer root to check it.

Try asking, “Which existing capability could handle passkey sign-in in this project?” [Discovery](skills/use/SKILL.md) checks the project’s adoption record before recommending a package. [Adoption](skills/adopt/SKILL.md) covers adding dependencies and verifying the consumer. For a specific task, see [UI](skills/ui/SKILL.md), [applications](skills/app/SKILL.md), [agent integrations](skills/agents/SKILL.md) or [extending the toolkit](skills/extend/SKILL.md).
