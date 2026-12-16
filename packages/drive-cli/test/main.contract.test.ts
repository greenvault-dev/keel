import { fakeClock } from "@keel-kit/base/testing/clock";
import { vitestApi } from "@keel-kit/contract-kit/vitest";
import { describeCliConformance, FakeDriver } from "../src/testing.ts";

describeCliConformance(
  () => () =>
    new FakeDriver({
      clock: fakeClock(),
      scratch: "scratch",
      screens: [{ name: "main", tree: { role: "document" } }],
    }),
  vitestApi,
);

import { expect, it } from "vitest";
import { main } from "../src/index.ts";

it("runs the web command examples against an injected driver", async () => {
  const sessions = new Map<string, FakeDriver>();
  const clock = fakeClock();
  const driver = () =>
    new FakeDriver({
      clock,
      scratch: "scratch",
      routes: { "http://127.0.0.1:3000": "page" },
      screens: [
        {
          name: "page",
          url: "http://127.0.0.1:3000",
          tree: {
            role: "document",
            children: [
              {
                role: "button",
                name: "Save",
                id: "save",
                frame: { unit: "css", x: 1, y: 1, width: 20, height: 30 },
              },
            ],
          },
          taps: { save: "saved" },
        },
        { name: "saved", tree: { role: "document", name: "Saved" } },
      ],
    });
  const call = (...argv: string[]) =>
    main(argv, { HOME: process.cwd() }, { sessions, driver, write: () => {} });
  expect(
    await call("web", "start", "http://127.0.0.1:3000", "--as", "page", "--preset", "desktop"),
  ).toBe(0);
  expect(await call("tree", "--on", "page")).toBe(0);
  expect(await call("tap", "role=button:Save", "--on", "page")).toBe(0);
  expect(await call("wait", "text=Saved", "--on", "page")).toBe(0);
  expect(await call("shot", "saved", "--on", "page")).toBe(0);
  expect(await call("stop", "--on", "page")).toBe(0);
  expect(await call("check", "https://example.org")).toBe(2);
});
