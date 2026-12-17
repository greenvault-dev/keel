import { fakeClock } from "@keel-kit/base/testing/clock";
import type { Envelope } from "@keel-kit/drive";
import { expect, it } from "vitest";
import { main } from "../src/index.ts";
import { FakeDriver } from "../src/testing.ts";

it("advertises Android and requires a lease before discovery or commands", async () => {
  let last: Envelope | undefined;
  const call = (...args: string[]) =>
    main(
      args,
      { HOME: process.cwd() },
      {
        write: (e) => {
          last = e;
        },
      },
    );
  expect(await call("--help")).toBe(0);
  expect(last?.data).toMatchObject({ commands: expect.arrayContaining(["android"]) });
  for (const args of [
    ["doctor", "android"],
    ["android", "start"],
    ["android", "shell", "--", "id"],
  ]) {
    expect(await call(...args)).toBe(10);
    expect(last?.error?.needsOwner).toBe("consent-required");
  }
});
it("routes open to the Android app and preserves unsupported exits", async () => {
  const driver = new FakeDriver({
    clock: fakeClock(),
    scratch: "scratch",
    kind: "android",
    capabilities: ["open"],
    screens: [{ name: "app", tree: { role: "application" } }],
    apps: { "example.app": "app" },
  });
  const sessions = new Map([["demo", driver]]);
  const call = (...args: string[]) =>
    main(args, { HOME: process.cwd() }, { sessions, write: () => {} });
  expect(await call("open", "example.app", "--on", "demo")).toBe(0);
  expect(await call("tree", "--on", "demo")).toBe(7);
  expect(await call("stop", "--on", "demo")).toBe(0);
});
