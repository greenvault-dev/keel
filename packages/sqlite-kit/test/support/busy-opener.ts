// Runs in a worker thread: opens the database through openDatabase with a logger that tells the parent when
// the open starts waiting for a lock, then reports the outcome and the journal mode.
import { parentPort, workerData } from "node:worker_threads";
import type { Logger } from "@keel-kit/log";
import { openDatabase } from "../../src/open.ts";

function send(message: { state: string; journalMode?: unknown; kind?: string }): void {
  parentPort?.postMessage(message, []);
}

const ignore = (): void => {};
const logger: Logger = {
  debug: ignore,
  info: (event) => {
    if (event === "sqlite.open_waiting") send({ state: "waiting" });
  },
  warn: ignore,
  error: ignore,
  child: () => logger,
};

const data: unknown = workerData;
const path = typeof data === "object" && data !== null ? Reflect.get(data, "path") : undefined;
const busyTimeoutMs =
  typeof data === "object" && data !== null ? Reflect.get(data, "busyTimeoutMs") : undefined;
if (typeof path !== "string" || typeof busyTimeoutMs !== "number") {
  throw new Error("busy-opener needs { path, busyTimeoutMs }");
}
const opened = openDatabase(
  { path, busyTimeoutMs, synchronous: "NORMAL", foreignKeys: true },
  logger,
);
if (opened.ok) {
  const row = opened.value.prepare("PRAGMA journal_mode").get();
  send({ state: "opened", journalMode: row === undefined ? undefined : Object.values(row)[0] });
  opened.value.close();
} else {
  send({ state: "failed", kind: opened.error.kind });
}
