---
"@keel-kit/toolkit-check": minor
---

engines-floor follows a reusable workflow called by local path, one level, with the call's inputs: a Node input
takes the call's value, a step that runs `pnpm run` over an input's lines runs the tests when one of those lines is
a test command, and in a workflow with node-gate's floor contract the call's `floor-nodes` give one leg each. A
reusable workflow from another repository is still not followed.
