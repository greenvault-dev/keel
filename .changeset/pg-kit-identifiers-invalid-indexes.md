---
"@keel-kit/pg-kit": minor
---

pg-kit now exports its identifier rules from the root, so packages that put app-given names into SQL apply
the same ones: `checkIdentifier`, `checkUnreserved`, `quoteIdentifier`, `qualifiedName`, `MAX_IDENTIFIER_BYTES`
and `errorText`. A `maxBytes` outside 1 to 63 is now refused. `./migrate` exports `invalidIndexes(q)`, the
query behind `failed.invalidIndexes`, which now names every INVALID index schema-qualified
(`schema.index`, quoted only where needed) whatever the `search_path`.
