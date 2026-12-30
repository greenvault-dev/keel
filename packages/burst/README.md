# @keel-kit/burst

## Purpose

Runs one command on a rented machine and deletes the machine afterwards. It takes the files as they are now,
uncommitted changes included, installs from the lockfiles, streams the output and returns the command's exit
code. It is the way around a full queue: `@keel-kit/test-gate` lets heavy commands take turns on one computer,
burst gives a command a computer of its own. Machines come from a provider behind a seam; Ubicloud is built in.

## Install

```sh
pnpm add -D @keel-kit/burst
```

Peers: `@keel-kit/base`, `@keel-kit/proc`, `@keel-kit/result` and `zod`; `@keel-kit/contract-kit` for
`./testing` only. It needs `git`, `ssh` and `ssh-keygen` on the caller's computer.

Pin exact versions in applications. Available once keel's packages are published.

```sh
export UBI_TOKEN=...                          # a personal access token of one Ubicloud project
keel-burst npm test                           # exits with the code of npm test
keel-burst --size standard-16 bash -c 'pnpm build && pnpm test'
keel-burst --list                             # what runs now, and until when
```

A run costs money from the machine's creation to its deletion. Ask whoever pays before starting one.

## API

| Entry | Platform | What it holds |
|---|---|---|
| `@keel-kit/burst` | node | runBurst, BurstOptions, BurstDeps, buildImage, ImageOptions, withMachine, MachineOptions, RemoteRun, RunRemote, START_TIMEOUT_MS, sweep, MACHINE_PREFIX, machineName, machineExpiry, takeSnapshot, Snapshot, SnapshotOptions, looksSecret, MachineProvider, Machine, MachineSpec, MachineState, ImageState, ubicloud, UbicloudOptions, DEFAULT_LOCATION, Remote, sshRemote, DEFAULT_SETUP, ENTER_HOOK, BurstFailures, BurstFailure, BURST_STEPS, BurstStep |
| `@keel-kit/burst/testing` | node | providerContract, describeProviderConformance, ProviderSubject, fakeProvider, FakeProvider, FakeProviderOptions |
| bin `keel-burst` | node | `keel-burst [options] [--] <command> [args...]`, `--build-image <name> --script <file>`, `--list`, `--sweep` |

`keel-burst --version` prints the installed package version. `--help` lists the options and their defaults.

**Exit codes.** The command's own; 124 when the machine's time was over; 125 when the command did not run (no
machine, a failed copy or setup); 128 + n when burst received signal n; 2 for a usage error. burst's own lines
and the setup's output go to stderr, so stdout holds the command's output alone.

- **Files.** The run gets the checkout as one git bundle without history: a commit where the branch left
  origin's default branch, the last commit, and the open changes on top. On the machine the branch, the
  open changes and `origin/<default branch>` are in place, so a check of changed files works. Ignored files
  stay behind. So do untracked `.env` files and private keys; burst names them. Submodule contents and git
  history are not taken along. Nothing comes back but the output.
- **Setup.** Before the command, `pnpm install --frozen-lockfile` or `npm ci` and `uv sync --frozen` run when
  their lockfile is at the top of the checkout. `--setup '<command>'` replaces that, `--setup ''` skips it.
- **Images.** `keel-burst --build-image dev --script prepare.sh` runs the script on a fresh machine and saves
  its disk; `--image dev` then starts from it. Saving an existing name replaces it. A prepared image may hold
  `~/.keel-burst/enter`, a shell file read in the checkout before the setup and the command.
- **Environment.** The command sees `KEEL_BURST=1`, and `KEEL_TEST_GATE=1` so a gated script starts at once.
  No variable of the caller is passed on.
- **Deletion.** The machine is deleted when the command ends, fails, is interrupted or outlives `--hours`
  (2 by default). A machine's name holds its expiry, so when a computer dies in the middle of a run, the next
  burst call from any computer, or `--sweep` on a timer, deletes what it left. If a deletion fails, burst says
  so with the machine's name. A spending cutoff at Ubicloud refuses new machines but leaves running ones
  running, and it also refuses GitHub runners in the same project, so give burst a project of its own.
- **Access.** Each run makes its own ssh key and forgets it. The machine's host key is accepted on the first
  connection. The provider's token is used by burst alone and reaches neither ssh, git nor the machine.

A provider of your own implements `MachineProvider` and runs `describeProviderConformance` on it.

## What it does not do

It has no queue, no pool of warm machines and no Mac: machines are Linux.
