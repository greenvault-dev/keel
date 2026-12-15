import type { FetchLike } from "@keel-kit/base";
import {
  defineFailures,
  err,
  type FailureOf,
  type Failures,
  ok,
  type Result,
} from "@keel-kit/result";
import { ErrorBody } from "@keel-kit/result/http";
import { z } from "zod";
import { authPaths, type PasswordRequest, sessionSchema } from "./contract.ts";
import type { ValidSession } from "./model.ts";
export const ClientFailures: Failures<{
  network: {};
  invalid_response: {};
  refused: { status: number; body: ErrorBody };
}> = defineFailures({
  network: z.object({}),
  invalid_response: z.object({}),
  refused: z.object({ status: z.number(), body: ErrorBody }),
});
export type ClientFailure = FailureOf<typeof ClientFailures>;
export interface AuthClient {
  login(input: PasswordRequest): Promise<Result<ValidSession<string>, ClientFailure>>;
  session(): Promise<Result<ValidSession<string>, ClientFailure>>;
  logout(): Promise<Result<void, ClientFailure>>;
}
export function createAuthClient(o: { baseUrl: string; fetch: FetchLike }): AuthClient {
  // A native browser fetch rejects the options object as its receiver.
  const { fetch, baseUrl } = o;
  async function request<T>(
    path: string,
    schema: z.ZodType<T>,
    input?: PasswordRequest,
  ): Promise<Result<T, ClientFailure>> {
    let response: Response;
    try {
      response = await fetch(baseUrl.replace(/\/$/, "") + path, {
        method: path === authPaths.session ? "GET" : "POST",
        credentials: "include",
        redirect: "error",
        cache: "no-store",
        ...(input
          ? { headers: { "Content-Type": "application/json" }, body: JSON.stringify(input) }
          : {}),
      });
    } catch (cause) {
      return err(ClientFailures.make("network", "auth request failed", {}, cause));
    }
    const data: unknown =
      response.status === 204 ? undefined : await response.json().catch(() => undefined);
    if (response.ok) {
      const parsed = schema.safeParse(data);
      if (parsed.success && (path !== authPaths.logout || response.status === 204))
        return ok(parsed.data);
    } else {
      const parsed = ErrorBody.safeParse(data);
      if (parsed.success)
        return err(
          ClientFailures.make("refused", "auth request refused", {
            status: response.status,
            body: parsed.data,
          }),
        );
    }
    return err(ClientFailures.make("invalid_response", "invalid auth response"));
  }
  return {
    login: (input) => request(authPaths.login, sessionSchema, input),
    session: () => request(authPaths.session, sessionSchema),
    logout: () => request(authPaths.logout, z.void()),
  };
}
