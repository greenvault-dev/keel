// The README names the Vitest range the ./vitest binding accepts. It must follow the peer
// range the package is published with, which the workspace catalog `peers` owns.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const read = (relative: string): string => readFileSync(new URL(relative, import.meta.url), "utf8");

function peerVitestRange(): string {
  const workspace = read("../../../pnpm-workspace.yaml");
  const peers = /^ {2}peers:\n((?: {4}.*\n)+)/m.exec(workspace)?.[1] ?? "";
  const range = /^ {4}vitest: (\S+)$/m.exec(peers)?.[1];
  if (range === undefined)
    throw new Error("pnpm-workspace.yaml has no vitest entry in catalogs.peers");
  return range;
}

describe("README install section", () => {
  const readme = read("../README.md");
  const manifest: unknown = JSON.parse(read("../package.json"));
  const range = peerVitestRange();
  const major = /^\^?(\d+)\./.exec(range)?.[1];

  it("takes vitest from the peers catalog", () => {
    expect(manifest).toMatchObject({ peerDependencies: { vitest: "catalog:peers" } });
    expect(major).toBeDefined();
  });

  it("installs the Vitest major the peer range accepts", () => {
    expect(readme).toContain(`pnpm add -D vitest@${major} `);
  });

  it("states the peer range", () => {
    expect(readme).toContain(`needs Vitest ${major} (peer range \`${range}\`)`);
  });
});
