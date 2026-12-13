---
"@keel-kit/result": patch
---

`toWire` reads each payload field through its declared schema, so a nested key the schema does not declare
stays in memory instead of reaching the wire.
