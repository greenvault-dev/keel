---
name: app
description: "Find Keel owners for app shells, installation, data storage, realtime events, server lifecycle, authentication and build or delivery checks."
version: 0.1.0
---

# Application boundaries

Start with [keel:use](../use/SKILL.md). Search each responsibility separately, e.g. `keel search lifecycle` or `keel search event log`. Check the dependency graph for a neutral contract, its runtime adapter and required peers. Import only the public entry points the application needs. Check consumer and workflow docs for delivery requirements before changing CI. Keep application policy and deployment settings in the project.
