# @keel-kit/burst

## 0.1.0

### Minor Changes

- 804b189: First release of burst: `keel-burst <command>` runs a command on a rented machine with the checkout's current files, returns its exit code and deletes the machine. Uncommitted changes go along; ignored files and untracked `.env` files and private keys stay behind. `--build-image` saves a prepared machine image, `--list` shows machines and `--sweep` deletes expired ones. `MachineProvider` is the seam to the provider, with Ubicloud built in and a contract and a fake under `./testing`.

### Patch Changes

- cda4090: Add npm keywords and describe the published package in the README.
- Updated dependencies [f94b114]
- Updated dependencies [5469af0]
- Updated dependencies [0279e78]
- Updated dependencies [a221445]
- Updated dependencies [aeb9c9a]
- Updated dependencies [cda4090]
- Updated dependencies [7567f84]
- Updated dependencies [5469af0]
- Updated dependencies [f38e2bf]
- Updated dependencies [5469af0]
- Updated dependencies [5469af0]
  - @keel-kit/base@0.1.0
  - @keel-kit/contract-kit@0.1.0
  - @keel-kit/result@0.1.0
  - @keel-kit/proc@0.1.0
