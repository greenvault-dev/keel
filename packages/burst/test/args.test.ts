import { expect, it } from "vitest";
import { parseBurstArgs } from "../src/args.ts";

it("ends its own options at the first command word and leaves the rest alone", () => {
  expect(
    parseBurstArgs(["--size", "standard-4", "npm", "test", "--", "--size", "x"], {}),
  ).toMatchObject({
    kind: "run",
    command: ["npm", "test", "--", "--size", "x"],
    common: { size: "standard-4", lifeMs: 7_200_000 },
  });
  expect(parseBurstArgs(["--setup", "", "--", "make"], { KEEL_BURST_IMAGE: "dev" })).toMatchObject({
    command: ["make"],
    setup: "",
    common: { image: "dev" },
  });
});

it.each([
  [[]],
  [["--nope", "npm"]],
  [["--hours", "0", "npm"]],
  [["--hours", "25", "npm"]],
  [["--list", "npm"]],
  [["npm test && npm run build"]],
  [["--", ""]],
  [["--build-image", "dev"]],
  [["--build-image", "Not Valid", "--script", "x"]],
])("refuses %j", (argv) => {
  expect(parseBurstArgs(argv, {}).kind).toBe("usage");
});

it("builds an image from the stock one, whatever runs boot from", () => {
  expect(
    parseBurstArgs(["--build-image", "dev", "--script", "s.sh"], { KEEL_BURST_IMAGE: "dev" }),
  ).toMatchObject({ kind: "image", name: "dev", common: { image: "ubuntu-noble" } });
});
