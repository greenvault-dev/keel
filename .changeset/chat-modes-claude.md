---
"@keel-kit/agent-claude-wire": minor
"@keel-kit/agent-claude-cli": minor
"@keel-kit/agent-claude-sdk": minor
---

A Claude session offers the engine's permission modes, the strictest first, and reports every change. On the CLI it starts in the mode the person's settings name. The mode without checks needs the new option `unrestricted`. A mode chosen while a plan waits for approval holds for the rest of that answer. A permission question without a reason is now ordinary, so an app's allow and deny policies take effect. With `hostPolicy` in the spec the engine also asks before scheduled prompts, worktree changes, messages to other agents, every web page and resources of connected servers. The CLI adapter then needs `settingSources: []`, so that the person's own rules do not answer for the app. Both adapters rate a request alike.

On the CLI, a question of a subagent stays open when the main answer ends, and your answer reaches the subagent. Before, it was closed as cancelled and the subagent waited for good. An interrupt that finds only a subagent at work now ends the turn. A spec that cannot start says why.

A chat in a linked folder or one with a very long path can be resumed.
