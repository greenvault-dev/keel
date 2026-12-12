// The EnvSource fake: variables and files from plain records, so a test loads a contract without touching
// the process or the disk.

import { err, ok } from "@keel-kit/result";
import type { EnvSource } from "../contract.ts";
import { ReadFailures } from "../failures.ts";

/** An EnvSource over `env`; `files` maps a path to its whole content. Any other path is not_found. */
export function fakeEnvSource(
  env: Readonly<Record<string, string | undefined>>,
  files?: Readonly<Record<string, string>>,
): EnvSource {
  const contents = new Map(Object.entries(files ?? {}));
  return {
    env: Object.freeze({ ...env }),
    readFile(path) {
      const content = contents.get(path);
      return content === undefined
        ? err(ReadFailures.make("not_found", "no such file"))
        : ok(content);
    },
  };
}
