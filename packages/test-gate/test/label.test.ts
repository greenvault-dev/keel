// gateLabel: every command line becomes a label file-lock accepts (one line, no URL), with secrets hidden.
import { REDACTED } from "@keel-kit/log/redact";
import { expect, it } from "vitest";
import { gateLabel, LABEL_COMMAND_MAX, URL_TEXT } from "../src/label.ts";

it.each<[string, string, readonly string[], string, string]>([
  ["a plain command line", "/usr/bin/vitest", ["run", "src/"], "/w", "vitest run src/ in /w"],
  [
    "a URL in a flag's value",
    "playwright",
    ["test", "--base-url=http://localhost:3000"],
    "/w",
    `playwright test --base-url=${URL_TEXT} in /w`,
  ],
  [
    "a URL with credentials as its own argument",
    "curl",
    ["https://user:pw@example.com/x?q=1"],
    "/w",
    `curl ${URL_TEXT} in /w`,
  ],
  [
    "a URL that ends a shell command",
    "sh",
    ["-c", "curl -s https://api.example.com; sleep 1"],
    "/w",
    `sh -c curl -s ${URL_TEXT}; sleep 1 in /w`,
  ],
  [
    "a URL with a semicolon inside it",
    "curl",
    ["https://example.com/a;b=1"],
    "/w",
    `curl ${URL_TEXT} in /w`,
  ],
  [
    "a URL at the end of a line",
    "sh",
    ["-c", "curl https://example.com\nsleep 1"],
    "/w",
    `sh -c curl ${URL_TEXT}; sleep 1 in /w`,
  ],
  ["a bare ://", "echo", ["a://", "://"], "/w", `echo ${URL_TEXT} ${URL_TEXT} in /w`],
  [
    "a multi-line script",
    "sh",
    ["-c", "echo a\n  echo b\r\n"],
    "/w",
    "sh -c echo a; echo b;  in /w",
  ],
  ["a line break in the folder", "sh", [], "/a\nb", "sh in /a; b"],
  [
    "a secret flag with =",
    "node",
    ["x.js", "--token=supersecret"],
    "/w",
    `node x.js --token=${REDACTED} in /w`,
  ],
  [
    "a secret flag followed by its value",
    "node",
    ["x.js", "--password", "hunter2", "--verbose"],
    "/w",
    `node x.js --password ${REDACTED} --verbose in /w`,
  ],
  [
    "a secret environment assignment",
    "env",
    ["API_KEY=abc", "DEBUG=1", "node"],
    "/w",
    `env API_KEY=${REDACTED} DEBUG=1 node in /w`,
  ],
  [
    "a credential shape log knows",
    "gh",
    ["api", `ghp_${"a".repeat(30)}`],
    "/w",
    `gh api ${REDACTED} in /w`,
  ],
])("gateLabel writes %s", (_name, command, args, cwd, label) => {
  expect(gateLabel(command, args, cwd)).toBe(label);
});

it("redacts before it cuts the command line, and the cut label stays within the limit", () => {
  const label = gateLabel("node", ["x".repeat(LABEL_COMMAND_MAX - 10), "--token=abcdefghij"], "/w");
  expect(label).not.toContain("abcd");
  expect(label.endsWith("... in /w")).toBe(true);
  expect(label.length).toBe(LABEL_COMMAND_MAX + " in /w".length);
});

it("never writes a line break or :// whatever the arguments", () => {
  const label = gateLabel("sh", ["-c", "curl http://a\nfile:///b\r://c"], "/w");
  expect(label).not.toMatch(/[\r\n]|:\/\//);
});
