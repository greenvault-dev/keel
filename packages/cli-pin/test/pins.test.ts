// Every pin file in keel parses, with real records for the platforms keel's images and machines use. The
// backend packages' pin.json files join the fixtures here as those packages land.
import { readdirSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { describe, expect, it } from "vitest";
import { readPin } from "../src/index.ts";

const packages = join(import.meta.dirname, "..", "..");
const fixtures = join(import.meta.dirname, "fixtures", "pins");
const pinFiles = [
  ...readdirSync(packages, { withFileTypes: true })
    .filter((d) => d.isDirectory())
    .map((d) => join(packages, d.name, "pin.json"))
    .filter((file) => readdirSync(join(file, "..")).includes("pin.json")),
  ...readdirSync(fixtures)
    .filter((name) => name.endsWith(".pin.json"))
    .map((name) => join(fixtures, name)),
];

describe("every pin.json in keel", () => {
  it("finds the pins (at least the real fixtures)", () => {
    expect(pinFiles.length).toBeGreaterThanOrEqual(2);
  });

  it.each(pinFiles.map((file) => [file.slice(packages.length + 1), file]))(
    "%s parses with records for linux-x64, linux-arm64 and darwin-arm64",
    (_name, file) => {
      const pin = readPin({ pinFile: pathToFileURL(file) });
      for (const platform of ["linux-x64", "linux-arm64", "darwin-arm64"] as const) {
        const record = pin.platforms[platform];
        expect(record, platform).toBeDefined();
        expect(Object.keys(record?.files ?? {}).length).toBeGreaterThan(0);
      }
    },
  );
});
