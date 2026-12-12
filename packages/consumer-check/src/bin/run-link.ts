// keel-link <keel-dir> <pkg...>: points this repository's installed keel packages at a local keel
// checkout, or adds them to the link that stands. Run keel-unlink to undo. Exit 0 linked (or linked
// already), 2 nothing changed or a link failed.

import { relative } from "node:path";
import { keelLink, repositoryRoot } from "../link.ts";

export function main(args: readonly string[]): void {
  const [keelDir = "", ...packages] = args;
  const cwd = process.cwd();
  const root = repositoryRoot(cwd);
  if (root !== cwd) console.log(`keel-link: working at the repository root ${relative(cwd, root)}`);
  const result = keelLink(root, keelDir, packages);
  if (result.ok) {
    const { added, state } = result.value;
    for (const link of added) console.log(`linked ${link.path} -> ${link.linkedTo}`);
    if (added.length === 0) {
      console.log(`keel-link: already linked, nothing to add; keel-unlink undoes the link`);
    } else if (added.length < state.links.length) {
      console.log(`keel-link: added to the link that stood; keel-unlink undoes all of it`);
    }
  } else {
    console.error(`keel-link: ${result.error.message}`);
    process.exitCode = 2;
  }
}
