---
"@keel-kit/guards": minor
---

Add `./tarball` with `readTarball(source, o?)`: the regular files of a gzipped tarball, given as a path or as
its bytes, read in memory with no program run and nothing unpacked to disk. It reads through `@keel-kit/base`'s
`./tar`, now a peer of guards (errors' codes are read with base's `errorCode` too), so it handles ustar prefixes, pax paths and GNU long
names, and fails `unreadable` for input that is not gzip, not a whole archive or one that base's reader refuses.
It resolves to its Result, and `scanTarball`, which reads through it, now returns a promise.
