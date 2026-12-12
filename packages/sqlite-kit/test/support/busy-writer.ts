// Runs in a worker thread: opens the database through openDatabase, announces the write, then writes.
// The parent holds the write lock until it sees the announcement.
import { parentPort, workerData } from "node:worker_threads";
import { openDatabase } from "../../src/open.ts";

function send(message: { state: string; errcode?: number }): void {
  parentPort?.postMessage(message, []);
}

const data: unknown = workerData;
const path = typeof data === "object" && data !== null ? Reflect.get(data, "path") : undefined;
const busyTimeoutMs =
  typeof data === "object" && data !== null ? Reflect.get(data, "busyTimeoutMs") : undefined;
if (typeof path !== "string" || typeof busyTimeoutMs !== "number") {
  throw new Error("busy-writer needs { path, busyTimeoutMs }");
}
const opened = openDatabase({ path, busyTimeoutMs, synchronous: "NORMAL", foreignKeys: true });
if (!opened.ok) throw new Error(opened.error.message);
const db = opened.value;
send({ state: "writing" });
try {
  db.exec("INSERT INTO t VALUES ('worker')");
  send({ state: "done" });
} catch (error) {
  const code: unknown =
    typeof error === "object" && error !== null ? Reflect.get(error, "errcode") : undefined;
  send({ state: "failed", errcode: typeof code === "number" ? code & 0xff : -1 });
} finally {
  db.close();
}
