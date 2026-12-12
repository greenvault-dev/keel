// The action pin rule: every remote action is pinned by a full commit SHA, and one action never has two SHAs.
// keel-check's action-pins check and keel's own workspace check both read workflows through it.

import type { TextFile } from "./repo.ts";

/** A broken pin, or one action pinned to several SHAs (`where` then lists the first place of each). */
export interface ActionPinFinding {
  /** "<path>:<line>", or several joined by ", ". */
  readonly where: string;
  readonly message: string;
}

export interface ActionPinsReport {
  /** The remote `uses:` references read; local actions (`./`) and `docker://` images are not counted. */
  readonly examined: number;
  readonly findings: readonly ActionPinFinding[];
}

const USES = /^\s*(?:-\s+)?uses:\s*(["']?)([^"'\s#]+)\1(?:\s*#\s*(.*))?/;
const SHA = /^[0-9a-f]{40}$/;

/**
 * Holds every remote `uses:` line of `files` to the pin rule: a full 40-character commit SHA after the last `@`,
 * and one SHA per action (actions compare case-insensitively) across all files. `requireVersionComment` also asks
 * for a comment after each SHA, such as `# v4.2.1`. Findings come per line in file order, then one per action
 * with several SHAs.
 */
export function checkActionPins(
  files: readonly TextFile[],
  o?: { readonly requireVersionComment?: boolean },
): ActionPinsReport {
  const findings: ActionPinFinding[] = [];
  const shas = new Map<string, Map<string, string>>(); // action -> sha -> first place
  let examined = 0;
  for (const file of files) {
    file.text.split("\n").forEach((line, i) => {
      const m = USES.exec(line);
      const ref = m?.[2];
      if (ref === undefined || ref.startsWith("./") || ref.startsWith("docker://")) return;
      examined++;
      const where = `${file.path}:${i + 1}`;
      const at = ref.lastIndexOf("@");
      const action = (at === -1 ? ref : ref.slice(0, at)).toLowerCase();
      const version = at === -1 ? "" : ref.slice(at + 1);
      if (!SHA.test(version)) {
        findings.push({ where, message: `${ref} is not pinned by a full commit SHA` });
        return;
      }
      if (o?.requireVersionComment === true && (m?.[3] ?? "").trim() === "")
        findings.push({ where, message: `${action} has no version comment after its SHA` });
      const seen = shas.get(action) ?? new Map<string, string>();
      if (!seen.has(version)) seen.set(version, where);
      shas.set(action, seen);
    });
  }
  for (const [action, seen] of shas) {
    if (seen.size > 1) {
      findings.push({
        where: [...seen.values()].join(", "),
        message: `${action} is pinned to ${seen.size} different SHAs; use one`,
      });
    }
  }
  return { examined, findings };
}
