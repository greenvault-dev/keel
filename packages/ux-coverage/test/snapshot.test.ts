import { mkdtempSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import manifest from "../package.json" with { type: "json" };
import { appendRecord, initialize, readProject } from "../src/node.ts";
import { offlineHtml, snapshot } from "../src/snapshot.ts";

it("keeps notes inert and opens only explicitly selected local images", () => {
  const root = mkdtempSync(join(tmpdir(), "ux-snapshot-"));
  const file = join(root, "screen.png");
  writeFileSync(file, Buffer.from("89504e470d0a1a0a", "hex"));
  symlinkSync(file, join(root, "link.png"));
  writeFileSync(join(root, "text.png"), "plain text");
  expect(initialize(root).ok).toBe(true);
  const summary = "</script><script>unexpected()</script>";
  const evidence = ["screen.png", "link.png", "text.png", "gone.png", "https://example.org"];
  expect(
    appendRecord(root, "search-reader-desktop", {
      kind: "review",
      reviewer: "reader",
      build: "first",
      runtime: "browser",
      screens: [],
      outcome: "blocked",
      summary,
      evidence,
    }).ok,
  ).toBe(true);
  const report = readProject(root);
  if (!report.ok) throw new Error(report.error.message);
  expect(snapshot(report.value, false, [], root)).toEqual({
    ...report.value,
    toolVersion: manifest.version,
  });
  expect(report.value).not.toHaveProperty("toolVersion");
  const scanned = snapshot(report.value, true, [], root);
  expect(scanned.artifacts).toEqual({
    "screen.png": { status: "available" },
    "link.png": { status: "refused" },
    "text.png": { status: "available" },
    "gone.png": { status: "missing" },
  });
  expect(() => snapshot(report.value, false, ["unlisted.png"], root)).toThrow();
  const data = snapshot(report.value, false, ["screen.png", "link.png", "text.png"], root);
  expect(data.toolVersion).toBe(manifest.version);
  expect(data.artifacts).toEqual({
    "screen.png": { status: "embedded", src: "data:image/png;base64,iVBORw0KGgo=" },
    "link.png": { status: "refused" },
    "text.png": { status: "unsupported" },
  });
  const html = offlineHtml(data, "", "");
  expect(html).not.toContain(summary);
  expect(
    JSON.parse(html.split('type="application/json">')[1]?.split("</script>")[0] ?? ""),
  ).toEqual(JSON.parse(JSON.stringify(data)));
});
