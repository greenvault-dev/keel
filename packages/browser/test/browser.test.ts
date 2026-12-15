import { systemClock } from "@keel-kit/base";
import { expect, it } from "vitest";
import { classifyPage } from "../src/detect.ts";
import { createFence, type FenceRoute } from "../src/fence.ts";
import {
  killStragglers,
  networkSettledMs,
  parseServerTiming,
  probeInstall,
  resolveChannel,
  switchArgs,
} from "../src/index.ts";
import { createFrameReader, encodeFrame } from "../src/pdf-sidecar.ts";

it("honours explicit selection and limits switches", async () => {
  const report = await probeInstall({
    platform: "linux",
    env: {},
    exists: (p) => p.endsWith("/chrome/chrome"),
  });
  expect(report.available).toEqual(["chrome"]);
  expect(resolveChannel("msedge", report.available)).toMatchObject({
    ok: false,
    error: { kind: "CHANNEL_MISSING" },
  });
  expect(resolveChannel(undefined, report.available, ["chrome"])).toEqual({
    ok: true,
    value: "chrome",
  });
  expect(switchArgs(["mute", "mute", "autoplay"])).toEqual([
    "--mute-audio",
    "--autoplay-policy=no-user-gesture-required",
  ]);
});
it("only signals an exact, rechecked profile owner", async () => {
  const calls: string[][] = [];
  const dir = process.cwd();
  const count = await killStragglers(dir, {
    clock: systemClock,
    exec: async (cmd, args) => {
      if (cmd === "kill") calls.push([...args]);
      return {
        code: 0,
        stderr: "",
        stdout: ["", "-other"]
          .map(
            (suffix, i) =>
              i +
              2 +
              " 1 " +
              (i + 2) +
              " chrome --user-data-dir=" +
              dir +
              suffix +
              " --no-startup-window",
          )
          .join("\n"),
      };
    },
  });
  expect([count, calls]).toEqual([1, [["-TERM", "2"]]]);
});
it("keeps in-flight requests and quoted timing labels", () => {
  const req = { url: "/", mark: 1, startedAt: 1, method: "GET" };
  expect(networkSettledMs([req], 5)).toBeUndefined();
  expect(networkSettledMs([{ ...req, endedAt: 8 }], 5)).toBe(13);
  expect(parseServerTiming('render;dur=2.3;desc="one, two", cache')).toEqual([
    { name: "render", duration: 2.3, description: "one, two" },
    { name: "cache" },
  ]);
});
it("classifies only what the detectors recognise", () => {
  const snapshot = { text: "", url: "", structure: ["main#missing"] };
  expect(classifyPage(snapshot, [])).toBe("unknown");
  expect(
    classifyPage(snapshot, [
      (s) => (s.structure.includes("main#missing") ? "gone" : "unavailable"),
    ]),
  ).toBe("gone");
});
it("reads fragmented and joined frames and refuses truncated or oversized input", () => {
  const bytes = Buffer.concat([encodeFrame("ü"), encodeFrame(3)]);
  const r = createFrameReader();
  expect(r.push(bytes.subarray(0, 5))).toEqual([]);
  expect(() => r.end()).toThrow();
  expect(r.push(bytes.subarray(5))).toEqual(["ü", 3]);
  r.end();
  expect(() => r.push(Buffer.alloc(4, 255))).toThrow();
});

it("fences only forbidden routes and removes its own handler", async () => {
  const fence = createFence(
    { allowHosts: ["example.com"], forbidden: [/blocked/g] },
    { clock: systemClock },
  );
  let installed: ((r: FenceRoute) => Promise<void>) | undefined;
  const uninstall = await fence.install({
    async route(_, handler) {
      installed = handler;
    },
    async unroute(_, handler) {
      expect(handler).toBe(installed);
      installed = undefined;
    },
  });
  const results: string[] = [];
  if (!installed) throw new Error("Missing route");
  for (const url of [
    "https://example.com/",
    "https://example.org/",
    "https://example.com/blocked?q=one",
    "https://example.com/blocked?q=two",
  ]) {
    await installed({
      request: () => ({ url: () => url }),
      async abort() {
        results.push("abort");
      },
      async fallback() {
        results.push("pass");
      },
    });
  }
  expect(results).toEqual(["pass", "abort", "abort", "abort"]);
  expect(fence.hits.map((h) => h.reason)).toEqual(["host", "forbidden", "forbidden"]);
  expect(JSON.stringify(fence.hits)).not.toContain("?");
  await uninstall();
  expect(installed).toBeUndefined();
});
