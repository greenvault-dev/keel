---
name: agents
description: "Find the Keel session contract, provider adapters, chat state, tool protocol, approval owner or model judge when building agent features."
---

# Agent integrations

Start with the index in [keel:use](../use/SKILL.md). Pick the session contract and the provider's package separately, and read both READMEs. Compare documented capabilities, event types, cancellation and approval behavior with the requirement. Keep provider details behind the adapter. Use the contract's fakes and conformance cases where available. A planned backend is insufficient evidence of support. Live provider calls require separate authorization.

## Score or classify text

For rubric scoring or a closed set of labels, look up `judge` and try its example with scripted replies. Use `structured-call` directly for other schema-validated responses. Check the caller's model allow-list, timeout, retries and budget account. Keep trusted rules separate from subject text.

Choose a fallback label that grants no permission. Require a decided verdict and an explicitly allowed label before acting. For scores, require a passing gate. A missing rule gives no decision. Keep the application's approval requirements in force.
