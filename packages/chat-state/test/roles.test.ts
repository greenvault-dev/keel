import { backendContract, CONFORMANCE_ROLES } from "@keel-kit/agent-contract/testing";
import { scriptedBackendFactory } from "@keel-kit/agent-contract/testing/backend";
import {
  applyEvents,
  emptyTranscript,
  type LoggedEvent,
} from "@keel-kit/agent-contract/transcript";
import { expect, it } from "vitest";
import { deriveRows } from "../src/index.ts";
import { ROW_GOLDENS } from "../src/testing.ts";

it("records the scripted roles", async () => {
  const goldens: Record<string, string[][]> = {};
  for (const role of CONFORMANCE_ROLES) {
    const samples: string[][] = [];
    const finish: (() => void | Promise<void>)[] = [];
    const make = scriptedBackendFactory();
    const sessions: LoggedEvent[][] = [];
    await backendContract.cases
      .find((x) => x.name === role)
      ?.run(
        async (name) => {
          const s = await make(name);
          const start = s.backend.start.bind(s.backend);
          s.backend.start = (spec, d) => {
            const rows: LoggedEvent[] = [];
            sessions.push(rows);
            return start(spec, {
              ...d,
              emit(body) {
                rows.push({ seq: rows.length + 1, at: d.clock.now(), v: 1, body });
                d.emit(body);
              },
            });
          };
          return s;
        },
        {
          signal: new AbortController().signal,
          onCleanup: (f) => finish.push(f),
          equal: (a, b) => expect(a).toEqual(b),
        },
      );
    for (const f of finish.toReversed()) await f();
    for (const rows of sessions)
      samples.push(
        deriveRows(applyEvents(emptyTranscript(), rows), {
          products: new Map(),
          outbox: new Map(),
        }).map(
          (r) =>
            r.kind +
            (r.kind === "request" ? ":" + r.state : r.kind === "turn" ? ":" + r.outcome : ""),
        ),
      );
    goldens[role] = samples;
  }
  expect(goldens).toEqual(ROW_GOLDENS);
});
