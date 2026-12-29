---
"@keel-kit/test-gate": minor
---

First release of test-gate: the `keel-test-gate` bin runs a full test command under a lock shared by every clone and worktree of a repository (or a named or machine-wide lock), through proc's group spawn, with signal forwarding and a nested-run bypass; `pickWorkers` sizes workers from idle cores; `./vitest` adds `resolveWorkers`, `ciTimeouts`, `useSweptTmp`, `tempDir` and `gateDefaults`. The bin's `--keep-dashes` passes a literal `--` on to the command, and a waiting gate names the lock's path. Waiting gates get the lock in the order they arrived. `useSweptTmp` takes a `clock`.

The lock label is always one line with no URL and no secret, so a command whose arguments hold a URL, a line break or a token runs under the lock instead of failing; the per-user temp fallback is `<system temp>/ktg-<uid>`, short enough for a stock macOS temp folder, and useSweptTmp warns when no default folder is short enough.

A `KEEL_STATE_HOME` or `XDG_STATE_HOME` that is not an absolute path, which keelPaths ignores, is named on the gate's stderr with the folder the lock goes to instead, and useSweptTmp logs `test_gate_path_ignored` for the cache variables. A command that handles a forwarded signal and exits with its own code still gives 128 + n, and the gate now prints that code on stderr. The lock label keeps a `;` that ends a URL's word: `curl https://api.example.com; sleep 1` reads `curl [url]; sleep 1`. The URL and line-break rules of the label are file-lock's `lockLabel`, no longer a copy.
