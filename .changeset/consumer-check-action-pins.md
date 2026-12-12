---
"@keel-kit/consumer-check": minor
---

Export `checkActionPins(files, o?)` from the root: the rule behind the `action-pins` check (every remote action
pinned by a full commit SHA, one SHA per action) over workflow files a caller has read, with the number of
remote references it examined and an option that also asks for a version comment after each SHA. The
`action-pins` check itself reports exactly as before.
