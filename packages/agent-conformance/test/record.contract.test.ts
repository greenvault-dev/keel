import { vitestApi } from "@keel-kit/contract-kit/vitest";
import { expect, it } from "vitest";
import {
  createReplayChild,
  describeBackendConformance,
  fakeClock,
  recordSession,
  scriptedBackendFactory,
  scrub,
} from "../src/index.ts";

describeBackendConformance(() => scriptedBackendFactory(), vitestApi);
it("records both directions, scrubs split secrets and restores stdin", async () => {
  const child = createReplayChild([
    { dir: "out", value: { id: 3 } },
    { dir: "stderr", text: "to" },
    { dir: "stderr", text: "ken\n" },
    { dir: "in", value: { id: 3, path: "home/file", debug: 1 } },
    { dir: "exit", code: 0 },
  ]);
  const before = Object.getOwnPropertyDescriptor(child.stdin, "write");
  const rec = recordSession({
    child,
    clock: fakeClock(),
    scrubbers: [scrub.secrets(["token"]), scrub.homeDir("home"), scrub.dropFields(["debug"])],
  });
  const exit = new Promise<void>((resolve) => child.onExit(() => resolve()));
  child.stdin.write('{"id":');
  child.stdin.write("3}\n");
  await exit;
  expect(rec.lines()).toEqual([
    { dir: "out", value: { id: 3 } },
    { dir: "stderr", text: "[redacted]\n" },
    { dir: "in", value: { id: 3, path: "~/file" } },
    { dir: "exit", code: 0 },
  ]);
  expect(Object.getOwnPropertyDescriptor(child.stdin, "write")).toEqual(before);
});

import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import {
  backendContract,
  CONFORMANCE_ROLES,
  checkEventInvariants,
  checkSnapshot,
} from "../src/index.ts";

it("gates writes and names the changed contract section", () => {
  const file = pathToFileURL(join(mkdtempSync(join(tmpdir(), "snapshot-")), "contract.json"));
  const live = { engine: "test", version: "1", sections: { tools: { read: true } } };
  const env = { KEEL_SNAPSHOT_UPDATE: "1" };
  expect(checkSnapshot({ file, live, env: { ...env, CI: "1" } })).toMatchObject({
    error: { kind: "update_in_ci" },
  });
  expect(checkSnapshot({ file, live, env })).toMatchObject({ value: { written: true } });
  expect(checkSnapshot({ file, live, env: {} })).toMatchObject({ value: { written: false } });
  live.sections.tools.read = false;
  expect(checkSnapshot({ file, live, env: {} })).toMatchObject({
    error: { kind: "drift", diff: expect.stringContaining("[tools] read") },
  });
});
it.each(CONFORMANCE_ROLES)("refuses events after exit from %s", async (role) => {
  const test = backendContract.cases.find((x) => x.name === role);
  if (!test) throw new Error("Missing role");
  const make = scriptedBackendFactory();
  const cleanups: (() => void | Promise<void>)[] = [];
  try {
    await expect(
      Promise.resolve().then(() =>
        test.run(
          async (name) => {
            const s = await make(name);
            const backend = s.backend;
            return {
              ...s,
              backend: {
                ...backend,
                capabilities: () => backend.capabilities(),
                start(spec, deps) {
                  return backend.start(spec, {
                    ...deps,
                    emit(b) {
                      deps.emit(b);
                      deps.emit({ type: "session_exited", reason: "stopped", resumable: true });
                      deps.emit({ type: "session_ready", handle: "bad", settings: {} });
                    },
                  });
                },
              },
            };
          },
          {
            signal: new AbortController().signal,
            onCleanup: (f) => {
              cleanups.push(f);
            },
            equal: (a, b) => expect(a).toEqual(b),
          },
        ),
      ),
    ).rejects.toMatchObject({ name: expect.stringMatching(/^(ConformanceError|AssertionError)$/) });
  } finally {
    for (const f of cleanups.toReversed()) await f();
  }
});
it("flags duplicated session exits", () => {
  const end = { type: "session_exited", reason: "stopped", resumable: true };
  expect(checkEventInvariants([end, end]).length).toBeGreaterThan(0);
});
