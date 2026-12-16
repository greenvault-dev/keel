import { type BackendDeps } from "@keel-kit/agent-contract";
import {
  type ChildLike,
  type CorrelatorFailure,
  CorrelatorFailures,
  createCorrelator,
  readJsonLines,
  stopChild,
  writeJsonLine,
} from "@keel-kit/agent-stdio";
import { type Cancel, type Json } from "@keel-kit/base";
import { err, ok, type Result } from "@keel-kit/result";
import { z } from "zod";
import type { CodexMethods } from "./methods.ts";
import {
  type CodexNotification,
  NotificationSchema,
  RequestSchema,
  ResponseSchema,
} from "./protocol.ts";
import { required } from "./required.ts";
export interface CodexRpcClient {
  readonly generation: string;
  call<M extends keyof CodexMethods>(
    method: M,
    params: CodexMethods[M]["params"],
    timeoutMs?: number,
  ): Promise<Result<CodexMethods[M]["result"], CorrelatorFailure>>;
  onNotification(fn: (n: CodexNotification) => void): Cancel;
}
export function transport(
  d: Pick<BackendDeps, "clock" | "ids">,
  timeout: number,
  tap?: (msg: Json, dir: "in" | "out") => void,
): Transport {
  const pending = createCorrelator(d),
    keys = new Map<string, string>(),
    listeners = new Set<(n: CodexNotification) => void>();
  let child: ChildLike | undefined,
    closed = false;
  function write(msg: Json) {
    if (!child || closed) return false;
    tap?.(msg, "out");
    return writeJsonLine(child.stdin, msg);
  }
  async function call(
    method: string,
    params: Json,
    ms = timeout,
  ): Promise<Result<Json, CorrelatorFailure>> {
    if (!child || closed) return err(CorrelatorFailures.make("not_running", "Engine unavailable"));
    const r = pending.open(ms);
    keys.set(r.id, r.key);
    if (!write({ id: r.id, method, params })) pending.fail(r.key, "Write failed");
    const result = await r.settled;
    keys.delete(r.id);
    return result;
  }
  function close() {
    closed = true;
    pending.closeAll();
  }
  const rpc: CodexRpcClient = {
    generation: pending.generation,
    async call<M extends keyof CodexMethods>(
      method: M,
      params: CodexMethods[M]["params"],
      ms?: number,
    ) {
      const r = await call(method, params, ms);
      if (!r.ok) return r;
      const value = r.value;
      if (!validReply(method, value))
        return err(CorrelatorFailures.make("remote_error", "Invalid result shape"));
      return ok(value);
    },
    onNotification(fn) {
      listeners.add(fn);
      return () => {
        listeners.delete(fn);
      };
    },
  };
  rawCalls.set(rpc, call);
  return {
    rpc,
    call,
    write,
    async open(
      proc: ChildLike,
      request: (r: CodexNotification & { id: string | number }) => void,
      gone: () => void,
    ) {
      child = proc;
      proc.onExit(() => {
        if (!closed) {
          close();
          gone();
        }
      });
      proc.onGone(() => {
        if (!closed) {
          close();
          gone();
        }
      });
      proc.stderr.onData(() => {});
      readJsonLines(proc.stdout, (value) => {
        if (closed) return;
        if (tap) tap(z.json().parse(value), "in");
        const response = ResponseSchema.safeParse(value).data;
        if (response) {
          const key = keys.get(String(response.id));
          if (key) {
            if ("error" in response) pending.fail(key, response.error.message);
            else pending.resolve(key, response.result);
          }
          return;
        }
        const req = RequestSchema.safeParse(value).data;
        if (req) {
          request(req);
          return;
        }
        const n = NotificationSchema.safeParse(value).data;
        if (n) for (const listener of listeners) listener(n);
      });
      const hello = await call("initialize", {
        clientInfo: { name: "keel", version: "1" },
        capabilities: { experimentalApi: true },
      });
      return hello.ok && write({ method: "initialized", params: {} }) ? hello.value : undefined;
    },
    async stop(graceMs = 1000) {
      close();
      if (child) await stopChild(child, { graceMs, clock: d.clock });
    },
  };
}
interface Transport {
  rpc: CodexRpcClient;
  call(method: string, params: Json, ms?: number): Promise<Result<Json, CorrelatorFailure>>;
  write(msg: Json): boolean;
  open(
    proc: ChildLike,
    request: (r: CodexNotification & { id: string | number }) => void,
    gone: () => void,
  ): Promise<Json | undefined>;
  stop(graceMs?: number): Promise<void>;
}
function validReply<M extends keyof CodexMethods>(
  method: M,
  value: Json,
): value is CodexMethods[M]["result"] {
  return (
    !!value &&
    typeof value === "object" &&
    !Array.isArray(value) &&
    required[method].every((k) => Object.hasOwn(value, k))
  );
}
export const rawCalls: WeakMap<CodexRpcClient, Transport["call"]> = new WeakMap();
