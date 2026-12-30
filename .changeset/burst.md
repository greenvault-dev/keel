---
"@keel-kit/burst": minor
---

First release of burst: `keel-burst <command>` runs a command on a rented machine with the checkout's current files, returns its exit code and deletes the machine. Uncommitted changes go along; ignored files and untracked `.env` files and private keys stay behind. `--build-image` saves a prepared machine image, `--list` shows machines and `--sweep` deletes expired ones. `MachineProvider` is the seam to the provider, with Ubicloud built in and a contract and a fake under `./testing`.
