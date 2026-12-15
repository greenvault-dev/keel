import { DispatchRequestSchema } from "@keel-kit/agent-contract/wire";
import type { Logger } from "@keel-kit/log";
import { defineFailures, type FailureOf, type Failures, type Result } from "@keel-kit/result";
import { type ErrorBody, toErrorBody } from "@keel-kit/result/http";
import { z } from "zod";
import type { SessionManager } from "./types.ts";

export const DispatchAuthFailures: Failures<{ unauthorized: {}; forbidden: {} }> = defineFailures({
  unauthorized: z.object({}),
  forbidden: z.object({}),
});
export type DispatchAuthFailure = FailureOf<typeof DispatchAuthFailures>;
export interface DispatchOptions {
  authorize(req: Request): Promise<Result<{ key: string; principal: string }, DispatchAuthFailure>>;
  logger?: Logger;
}
function failure(status: number, body: ErrorBody): Response {
  return Response.json(body, { status });
}
export function createDispatchHandler(
  manager: SessionManager,
  o: DispatchOptions,
): (req: Request) => Promise<Response> {
  return async (req) => {
    const raw: unknown = await req
      .clone()
      .json()
      .catch(() => null);
    const parsed = DispatchRequestSchema.safeParse(raw);
    if (!parsed.success) return failure(400, { error: "invalid" });
    const { key, command, tabId } = parsed.data;
    const auth = await o.authorize(req);
    if (!auth.ok)
      return failure(auth.error.kind === "unauthorized" ? 401 : 403, toErrorBody(auth.error));
    if (auth.value.key !== key) {
      o.logger?.warn("dispatch.key_mismatch", { key });
      return failure(403, { error: "forbidden" });
    }
    if (manager.shuttingDown) return failure(409, { error: "shutting_down" });
    return Response.json(
      await manager.dispatch(key, command, tabId === undefined ? {} : { tabId }),
    );
  };
}
