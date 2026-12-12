import { describe, expect, it } from "vitest";
import { checkActionPins } from "../src/index.ts";

const SHA_A = "a".repeat(40);
const SHA_B = "b".repeat(40);
const workflow = (lines: readonly string[]): string =>
  `jobs:\n  x:\n    steps:\n${lines.join("\n")}\n`;

describe("checkActionPins", () => {
  const files = [
    {
      path: ".github/workflows/ci.yml",
      text: workflow([
        `      - uses: actions/checkout@${SHA_A} # v4.2.1`,
        "      - uses: ./.github/actions/local",
        "      - uses: docker://alpine:3",
        `      - uses: "actions/setup-node@v4"`,
        `      - uses: Actions/Checkout@${SHA_B}`,
      ]),
    },
    { path: ".github/actions/x/action.yml", text: "runs:\n  steps:\n    - uses: some/action\n" },
  ];

  it("counts remote references and reports tags, missing refs and a second SHA", () => {
    const report = checkActionPins(files);
    expect(report.examined).toBe(4);
    expect(report.findings).toEqual([
      {
        where: ".github/workflows/ci.yml:7",
        message: "actions/setup-node@v4 is not pinned by a full commit SHA",
      },
      {
        where: ".github/actions/x/action.yml:3",
        message: "some/action is not pinned by a full commit SHA",
      },
      {
        where: ".github/workflows/ci.yml:4, .github/workflows/ci.yml:8",
        message: "actions/checkout is pinned to 2 different SHAs; use one",
      },
    ]);
  });

  it("asks for a version comment after each SHA only when told to", () => {
    const report = checkActionPins(files, { requireVersionComment: true });
    expect(report.findings.map((f) => `${f.where} ${f.message}`)).toContain(
      ".github/workflows/ci.yml:8 actions/checkout has no version comment after its SHA",
    );
    expect(report.findings).toHaveLength(4);
  });
});
