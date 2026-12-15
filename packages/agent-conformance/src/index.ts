import { type ChildLike, readJsonLines } from "@keel-kit/agent-stdio";
import type { RecordedLine } from "@keel-kit/agent-stdio/testing/spawner";
import type { Clock, Json } from "@keel-kit/base";
import { createRedactor } from "@keel-kit/log/redact";
import { invariant } from "@keel-kit/result";

export {
  type BackendFactory,
  backendContract,
  CONFORMANCE_ROLES,
  checkEventInvariants,
  describeBackendConformance,
} from "@keel-kit/agent-contract/testing";
export {
  createScriptedBackend,
  scriptedBackendFactory,
} from "@keel-kit/agent-contract/testing/backend";
export {
  createReplayChild,
  createReplaySpawner,
  type RecordedLine,
} from "@keel-kit/agent-stdio/testing/spawner";
export { fakeClock } from "@keel-kit/base/testing/clock";
export * from "./snapshot.ts";
export interface Scrubber {
  name: string;
  apply(line: RecordedLine): RecordedLine | null;
}
function transform(name: string, text: (s: string) => string, value: (v: Json) => Json): Scrubber {
  return {
    name,
    apply(line) {
      switch (line.dir) {
        case "stderr":
          return { ...line, text: text(line.text) };
        case "exit":
          return line;
        default:
          return { ...line, value: value(line.value) };
      }
    },
  };
}
export const scrub = {
  homeDir(home: string): Scrubber {
    invariant(home.length > 0, "empty home");
    const hide = (s: string) => s.replaceAll(home, "~");
    const visit = (v: Json): Json =>
      typeof v === "string"
        ? hide(v)
        : Array.isArray(v)
          ? v.map(visit)
          : v && typeof v === "object"
            ? Object.fromEntries(Object.entries(v).map(([k, x]) => [hide(k), visit(x)]))
            : v;
    return transform("homeDir", hide, visit);
  },
  dropInit(): Scrubber {
    return {
      name: "dropInit",
      apply(line) {
        if ("value" in line) {
          const v = line.value;
          if (
            v &&
            typeof v === "object" &&
            !Array.isArray(v) &&
            (v["type"] === "init" || v["subtype"] === "init")
          )
            return null;
        }
        return line;
      },
    };
  },
  dropFields(path: string[]): Scrubber {
    return transform(
      "dropFields",
      (s) => s,
      (v) => {
        const out = structuredClone(v);
        let cur: unknown = out;
        for (const [i, key] of path.entries()) {
          if (!cur || typeof cur !== "object" || !Object.hasOwn(cur, key)) break;
          if (i === path.length - 1) Reflect.deleteProperty(cur, key);
          else cur = Reflect.get(cur, key);
        }
        return out;
      },
    );
  },
  secrets(values: string[]): Scrubber {
    const r = createRedactor({ exact: () => values });
    return transform(
      "secrets",
      (s) => r.text(s),
      (v) => JSON.parse(JSON.stringify(r.value(v))),
    );
  },
};
export function recordSession({
  child,
  clock,
  scrubbers,
  maxBytes = 8 * 1024 * 1024,
}: {
  child: ChildLike;
  clock: Clock;
  scrubbers: Scrubber[];
  maxBytes?: number;
}): { lines(): RecordedLine[]; stop(): void; truncated(): boolean; elapsedMs(): number } {
  invariant(Number.isSafeInteger(maxBytes) && maxBytes > 0, "Invalid recording limit");
  const recorded: RecordedLine[] = [];
  let active = true,
    stderr = "",
    used = 0,
    overflow = false;
  const start = clock.now();
  let end: number | undefined;
  function append(line: RecordedLine) {
    if (!active) return;
    let next: RecordedLine | null = line;
    for (const s of scrubbers) {
      if (!next) return;
      next = s.apply(next);
    }
    if (next) recorded.push(next);
  }
  function flush() {
    if (stderr) {
      append({ dir: "stderr", text: stderr });
      stderr = "";
    }
  }
  function count(text: string) {
    if (!active) return false;
    used += new TextEncoder().encode(text).length;
    if (used > maxBytes) {
      overflow = true;
      stderr = "";
      stop();
      return false;
    }
    return true;
  }
  // oxlint-disable-next-line typescript/unbound-method -- restored verbatim and bound before invocation
  const original = child.stdin.write;
  const off = [
    child.stderr.onData((s) => {
      if (count(s)) {
        stderr += s;
        const at = stderr.lastIndexOf("\n") + 1;
        if (at) {
          append({ dir: "stderr", text: stderr.slice(0, at) });
          stderr = stderr.slice(at);
        }
      }
    }),
  ];
  off.push(
    readJsonLines(
      {
        onData: (cb) =>
          child.stdout.onData((s) => {
            if (count(s)) cb(s);
          }),
      },
      (value) => append({ dir: "in", value: JSON.parse(JSON.stringify(value)) }),
    ),
  );
  const write = original.bind(child.stdin);
  off.push(
    readJsonLines(
      {
        onData(cb) {
          child.stdin.write = (s) => {
            if (count(s)) cb(s);
            return write(s);
          };
          return () => {
            child.stdin.write = original;
          };
        },
      },
      (value) => append({ dir: "out", value: JSON.parse(JSON.stringify(value)) }),
    ),
  );
  function stop() {
    if (!active) return;
    flush();
    active = false;
    end = clock.now();
    for (const cancel of off) cancel();
  }
  child.onExit((code, signal) => {
    flush();
    append({ dir: "exit", code, ...(signal ? { signal } : {}) });
    stop();
  });
  child.onGone(() => {
    flush();
    append({ dir: "exit", code: null });
    stop();
  });
  return {
    stop,
    lines: () => structuredClone(recorded),
    truncated: () => overflow,
    elapsedMs: () => (end ?? clock.now()) - start,
  };
}
