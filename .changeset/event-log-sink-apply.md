---
"@keel-kit/event-log": minor
---

Add `Sink.apply(ops, o?)`: lands ready-made ops (writes, removes included, and publishes) with the same
`beforeWrite` hooks and publish order as `write`, which now is `apply` of the routed ops, so a handler that
receives batches from another process writes through the sink. A batch of publishes only, with a producer,
lands as an empty write that takes no seq but records the producer's batch, and its publishes wait for it, so
a retry is `duplicate` and publishes nothing. The store contract now requires that an empty producer batch is
recorded. Deep equality of bodies comes from `@keel-kit/base`'s `jsonEqual`.
