// What runs on the machine, as shell scripts, and the ssh command that carries them there.
import type { Machine } from "./provider.ts";
import type { Snapshot } from "./snapshot.ts";

/** Turns a script into the local command that runs it on the machine. */
export type Remote = (
  machine: Machine,
  script: string,
) => { readonly cmd: string; readonly args: string[] };

export function quote(word: string): string {
  return /^[\w@%+=:,./-]+$/.test(word) ? word : `'${word.replaceAll("'", `'\\''`)}'`;
}

/** ssh with a key and a known-hosts file of its own; the person's ssh configuration stays out of it. */
export function sshRemote(o: { readonly key: string; readonly knownHosts: string }): Remote {
  return (machine, script) => ({
    cmd: "ssh",
    args: [
      "-F",
      "/dev/null",
      "-i",
      o.key,
      ...[
        "IdentitiesOnly=yes",
        "BatchMode=yes",
        `UserKnownHostsFile=${o.knownHosts}`,
        // The machine is minutes old, so its host key is taken on the first connection.
        "StrictHostKeyChecking=accept-new",
        "ConnectTimeout=10",
        "ServerAliveInterval=15",
        "ServerAliveCountMax=8",
        "LogLevel=ERROR",
      ].flatMap((opt) => ["-o", opt]),
      `${machine.user}@${machine.address ?? ""}`,
      `exec bash -lc ${quote(script)}`,
    ],
  });
}

const checkout = (s: Snapshot): string => `"$HOME"/work/${quote(s.name)}`;

/** Reads the bundle from stdin and leaves the checkout as it was here: same branch, same open changes. */
export function restoreScript(s: Snapshot): string {
  const branch = quote(`refs/heads/${s.branch}`);
  return [
    "set -e",
    `mkdir -p ${checkout(s)}`,
    `cd ${checkout(s)}`,
    "cat > ../files.bundle",
    "git init -q",
    "git fetch -q ../files.bundle 'refs/burst/*:refs/burst/*'",
    "rm ../files.bundle",
    `git update-ref ${branch} refs/burst/head`,
    ...(s.base === undefined
      ? []
      : [
          `git update-ref ${quote(`refs/remotes/origin/${s.base}`)} refs/burst/base`,
          `git symbolic-ref refs/remotes/origin/HEAD ${quote(`refs/remotes/origin/${s.base}`)}`,
        ]),
    "git checkout -q --detach refs/burst/tree",
    `git symbolic-ref HEAD ${branch}`,
    "git reset -q",
  ].join("\n");
}

/** Lets an image prepare the shell (a Node version, a PATH) once it stands in the checkout. */
export const ENTER_HOOK = ".keel-burst/enter";
const enter = `if [ -f "$HOME/${ENTER_HOOK}" ]; then . "$HOME/${ENTER_HOOK}"; fi`;

/** Installs from the lockfiles at the top of the checkout. */
export const DEFAULT_SETUP: string = [
  "if [ -f pnpm-lock.yaml ]; then pnpm install --frozen-lockfile",
  "elif [ -f package-lock.json ]; then npm ci --no-audit --no-fund",
  "fi",
  "if [ -f uv.lock ]; then uv sync --frozen; fi",
].join("\n");

export function setupScript(s: Snapshot, setup: string): string {
  return ["set -e", `cd ${checkout(s)}`, enter, setup].join("\n");
}

export function commandScript(s: Snapshot, command: readonly string[]): string {
  const dir = s.subdir === "" ? "" : `cd ${quote(s.subdir)}`;
  return [
    `cd ${checkout(s)} || exit 1`,
    enter,
    dir,
    // A machine of its own needs no queue.
    "export KEEL_BURST=1 KEEL_TEST_GATE=1",
    `exec ${command.map(quote).join(" ")}`,
  ]
    .filter((line) => line !== "")
    .join("\n");
}
