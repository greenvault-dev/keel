// Scripted screens shared by the FakeDriver tests and the contract runs.
import { fakeClock } from "@keel-kit/base/testing/clock";
import type { TargetKind, Verb } from "../../src/index.ts";
import { FakeDriver, type FakeScreen } from "../../src/testing/driver.ts";
import type { DriverSubject } from "../../src/testing.ts";

export const SCRATCH = "/scratch/session-1";

export const SCREENS: readonly FakeScreen[] = [
  {
    name: "sign-in",
    url: "https://app.example/sign-in?next=%2Fhome",
    title: "Sign in",
    app: "com.example.app",
    tree: {
      role: "main",
      frame: { unit: "css", x: 0, y: 0, width: 400, height: 800 },
      children: [
        {
          role: "textbox",
          name: "Email",
          id: "email",
          frame: { unit: "css", x: 10, y: 10, width: 300, height: 40 },
        },
        {
          role: "button",
          name: "Continue",
          id: "continue",
          frame: { unit: "css", x: 10, y: 60, width: 100, height: 40 },
        },
        { role: "status", name: "Offline", id: "banner", states: ["hidden"] },
        { role: "button", name: "Help", id: "help", states: ["covered"] },
      ],
    },
    taps: { continue: "loading" },
    keys: { Enter: "loading" },
    logs: [{ level: "info", text: "page ready" }],
    requests: [{ url: "https://app.example/api/session?token=abc", status: 200, ms: 20 }],
  },
  {
    name: "loading",
    url: "https://app.example/loading",
    title: "Loading",
    tree: { role: "main", children: [{ role: "progressbar", name: "Loading" }] },
    after: { ms: 300, to: "home" },
    logs: [{ level: "error", text: "slow response" }],
  },
  {
    name: "home",
    url: "https://app.example/home",
    title: "Home",
    keyboardUp: true,
    tree: { role: "main", children: [{ role: "heading", name: "Welcome back", id: "greeting" }] },
  },
];

export function fakeSubject(o?: {
  readonly kind?: TargetKind;
  readonly capabilities?: readonly Verb[];
}): DriverSubject & { readonly driver: FakeDriver } {
  const clock = fakeClock({ now: 1_000 });
  const driver = new FakeDriver({
    clock,
    scratch: SCRATCH,
    screens: SCREENS,
    routes: { "https://app.example/home": "home", "about:blank": "sign-in" },
    apps: { "com.example.app": "sign-in" },
    eval: (js, screen) => (js === "1" ? 1 : js === "title" ? screen.title : undefined),
    ...(o?.kind === undefined ? {} : { kind: o.kind }),
    ...(o?.capabilities === undefined ? {} : { capabilities: o.capabilities }),
  });
  return {
    driver,
    scratch: SCRATCH,
    unmet: { kind: "text", text: "never shown" },
    met: { kind: "visible", at: { by: "id", id: "email" } },
    pass: (ms) => clock.advance(ms),
  };
}
