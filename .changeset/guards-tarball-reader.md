---
"@keel-kit/guards": minor
---

Add `./tarball` with `readTarball(source, o?)`: the regular files of a gzipped tarball, given as a path or as
its bytes, read in memory with no program run and nothing unpacked to disk. It handles ustar prefixes, pax paths
and GNU long names, and fails `unreadable` for input that is not gzip or not a whole archive. `scanTarball` now
reads through it.
