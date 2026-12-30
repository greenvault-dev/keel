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
export UBI_PROJECT=pj...                      # that project's id, from its address in the console
keel-burst npm test                           # exits with the code of npm test
keel-burst --size standard-16 bash -c 'pnpm build && pnpm test'
keel-burst --list                             # what runs now, and until when
```

Each run is billed to the project from the machine's creation to its deletion. The stock image has no Node or
other tools, so save an image with yours first (Images, below) and name it with `--image` or `KEEL_BURST_IMAGE`.

## API

| Entry | Platform | What it holds |
|---|---|---|
| `@keel-kit/burst` | node | runBurst, BurstOptions, BurstDeps, buildImage, ImageOptions, withMachine, MachineOptions, RemoteRun, RunRemote, START_TIMEOUT_MS, sweep, MACHINE_PREFIX, machineName, machineExpiry, takeSnapshot, Snapshot, SnapshotOptions, looksSecret, MachineProvider, Machine, MachineSpec, MachineState, ImageState, ubicloud, UbicloudOptions, DEFAULT_LOCATION, Remote, sshRemote, DEFAULT_SETUP, ENTER_HOOK, BurstFailures, BurstFailure, BURST_STEPS, BurstStep |
| `@keel-kit/burst/testing` | node | providerContract, describeProviderConformance, ProviderSubject, fakeProvider, FakeProvider, FakeProviderOptions |
| bin `keel-burst` | node | `keel-burst [options] [--] <command> [args...]`, `--build-image <name> --script <file>`, `--list`, `--sweep` |

`keel-burst --version` prints the installed package version. `--help` lists the options and their defaults.

**Exit codes.** The command's own; 124 when the machine's time was over; 125 when the command did not run (no
machine, a failed copy or setup); 128 + n when burst received signal n; 2 for a usage error.
255 can also mean that the connection broke. burst's own lines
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
  (2 by default). A machine's name holds its expiry, so when a computer dies in the middle of a run, the
  machine stays until then; after that, the next run from any computer, or `--sweep` on a timer, deletes it. Both
  look at one location. If a deletion fails, burst says so with the machine's name. A spending cutoff at Ubicloud
  refuses new machines but leaves running ones running, and it also refuses GitHub runners in the same project.
- **Access.** Each run makes its own ssh key and forgets it. The machine's host key is accepted on the first
  connection. The provider's token is used by burst alone and reaches neither ssh, git nor the machine.

## Seams

| Seam | Default | Fake |
|---|---|---|
| `MachineProvider` | `ubicloud({ token, project })` | `fakeProvider()` from `./testing` |
| `remote` | `sshRemote`, with the run's own key | a local shell: `(_machine, script) => ({ cmd: "bash", args: ["-c", script] })` |
| `clock`, `random` | the bin passes base's system ones | `@keel-kit/base/testing` |
| `exec`, `spawn` | the bin passes proc's `boundedExec`; `spawnGroup` | `@keel-kit/proc/testing/exec` |
| `signal`, `say`, `env`, `dir` | the bin: its own signals, stderr, a short list of variables, a temp folder | plain values |

## Testing

A provider of your own implements `MachineProvider` and runs the same contract that `fakeProvider` passes:

```ts
import { vitestApi } from "@keel-kit/contract-kit/vitest";
import { describeProviderConformance, fakeProvider } from "@keel-kit/burst/testing";

describeProviderConformance(
  () => ({
    provider: fakeProvider(),
    spec: { name: "one", size: "small", image: "base", publicKey: "ssh-ed25519 AAAA" },
    pause: async () => {},
  }),
  vitestApi,
);
```

On a real provider the contract rents a machine and costs money.

## Lessons

- A bundle of a repository's branch carries its whole history, which can be hundreds of megabytes;
  three commits without history carry the files alone, and a check of changed files still finds the branch point.
- The answer to a create request can be lost while the machine starts. So deletion is due from the moment
  creation is asked for, not from the moment it is confirmed.
- A state file on the computer that started a machine is no help when that computer is gone. The expiry in the
  machine's name is.
- Ubicloud's API does not say which project a token belongs to, and answers a wrong project with 404. Reading
  that as an empty list would make a sweep of the wrong project look clean, so burst takes the project's id and
  reports the 404.

## Not included

A queue, warm machines and bringing files back. Machines are Linux, so macOS is not supported.
