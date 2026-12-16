import type { InprocTool, InprocToolResult } from "@keel-kit/agent-contract";
import type { Clock, IdSource } from "@keel-kit/base";
import type { Sink } from "@keel-kit/event-log";
import type { Logger } from "@keel-kit/log";
import { err, ok } from "@keel-kit/result";
import { z } from "zod";
import {
  CLIENT_TOOL_NAMES,
  ClaimFailures,
  type ClaimResult,
  inputs,
  type UiAnswer,
  type UiEventBody,
  type UiRequest,
} from "./index.ts";
export interface UiRequestBroker {
  tools(): InprocTool[];
  claim(id: string, tabId: string): ClaimResult;
  answer(id: string, tabId: string, a: UiAnswer): ClaimResult;
  pending(key: string): readonly UiRequest[];
}
export interface BrokerOptions {
  sinkFor(key: string): Sink<UiEventBody>;
  clock: Clock;
  ids: IdSource;
  timeoutMs: number;
  logger?: Logger;
}
interface Open {
  key: string;
  request: UiRequest;
  owner?: string;
  emit(body: UiEventBody): Promise<void>;
  finish(a?: UiAnswer): void;
}
const descriptions = {
  describe_view: "List registered views, current state, actions and anchors",
  run_view_action: "Run an action on a registered view",
  highlight: "Scroll to and highlight an element",
  navigate: "Open a local route",
};
const failed = (content: string): InprocToolResult => ({ content, isError: true });
export function createUiRequestBroker(o: BrokerOptions): UiRequestBroker {
  const open = new Map<string, Open>();
  function check(id: string, tab: string, answer: boolean): ClaimResult {
    const p = open.get(id);
    if (!p) return err(ClaimFailures.make("unknown", "Request is closed", {}));
    if (!tab || (p.request.tabId && p.request.tabId !== tab) || (answer && p.owner !== tab))
      return err(ClaimFailures.make("wrong_tab", "Wrong tab", {}));
    if (p.owner && p.owner !== tab) return err(ClaimFailures.make("taken", "Already claimed", {}));
    return ok(undefined);
  }
  return {
    pending(key) {
      return Array.from(open.values())
        .filter((p) => p.key === key)
        .map((p) => p.request);
    },
    claim(id, tabId) {
      const result = check(id, tabId, false),
        p = open.get(id);
      if (p && result.ok && !p.owner) {
        p.owner = tabId;
        void p.emit({ type: "ui.claimed", id, tabId }).catch(() => p.finish());
      }
      return result;
    },
    answer(id, tabId, a) {
      const result = check(id, tabId, true);
      if (result.ok) open.get(id)?.finish(a);
      return result;
    },
    tools() {
      return CLIENT_TOOL_NAMES.map((name) => ({
        name,
        family: "other",
        description: descriptions[name],
        inputSchema: z.json().parse(z.toJSONSchema(inputs[name])),
        async run(input, { context, signal }) {
          const key = context?.key,
            tabId = context?.tabId;
          if (
            typeof key !== "string" ||
            !key ||
            (tabId !== undefined && (typeof tabId !== "string" || !tabId)) ||
            !inputs[name].safeParse(input).success
          )
            return failed("Invalid request");
          if (signal.aborted) return failed("Interrupted");
          const id = o.ids.next(),
            sink = o.sinkFor(key);
          const request: UiRequest = {
            type: "ui.request",
            id,
            tool: name,
            input,
            ...(tabId ? { tabId } : {}),
          };
          let writes = Promise.resolve();
          function emit(body: UiEventBody) {
            writes = writes.then(async () => {
              await sink.write([body]);
            });
            return writes;
          }
          return new Promise<InprocToolResult>((resolve) => {
            const abort = () => finish();
            const cancel = o.clock.setTimeout(abort, o.timeoutMs);
            function finish(a?: UiAnswer, reason?: string) {
              if (!open.delete(id)) return;
              cancel();
              signal.removeEventListener("abort", abort);
              const saved = emit(
                a ? { type: "ui.answered", id, ok: a.ok } : { type: "ui.expired", id },
              );
              if (!a)
                resolve(failed(reason ?? (signal.aborted ? "Interrupted" : "Request expired")));
              void saved.then(
                () => {
                  if (a) resolve(a.ok ? { content: a.value } : failed(a.error.kind));
                },
                () => {
                  o.logger?.warn("ui.write_failed", { tool: name });
                  resolve(failed("Event write failed"));
                },
              );
            }
            signal.addEventListener("abort", abort, { once: true });
            open.set(id, { key, request, emit, finish });
            void emit(request).catch(() => finish(undefined, "Event write failed"));
          });
        },
      }));
    },
  };
}
