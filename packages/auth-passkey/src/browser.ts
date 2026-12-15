import type { ValidSession } from "@keel-kit/auth";
import { sessionSchema } from "@keel-kit/auth/contract";
import type { FetchLike } from "@keel-kit/base";
import {
  defineFailures,
  err,
  type FailureOf,
  type Failures,
  ok,
  type Result,
} from "@keel-kit/result";
import {
  browserSupportsWebAuthn,
  startAuthentication,
  startRegistration,
} from "@simplewebauthn/browser";
import { z } from "zod";
import {
  creationSchema,
  enrolledSchema,
  passkeyPaths as paths,
  requestSchema,
} from "./contract.ts";
export interface PasskeyClient {
  baseUrl: string;
  fetch: FetchLike;
}
export const BrowserFailures: Failures<{
  unsupported: {};
  cancelled: {};
  invalid_response: {};
  refused: { status: number };
  network: {};
  ceremony: {};
}> = defineFailures({
  unsupported: z.object({}),
  cancelled: z.object({}),
  invalid_response: z.object({}),
  refused: z.object({ status: z.number() }),
  network: z.object({}),
  ceremony: z.object({}),
});
export type BrowserFailure = FailureOf<typeof BrowserFailures>;
export function passkeySupported(): boolean {
  return "window" in globalThis && browserSupportsWebAuthn();
}
async function post<T>(
  { baseUrl, fetch }: PasskeyClient,
  path: string,
  schema: z.ZodType<T>,
  data: unknown = {},
): Promise<Result<T, BrowserFailure>> {
  try {
    const response = await fetch(baseUrl.replace(/\/$/, "") + path, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      cache: "no-store",
      credentials: "include",
      redirect: "error",
      body: JSON.stringify(data),
    });
    if (!response.ok)
      return err(BrowserFailures.make("refused", "request refused", { status: response.status }));
    const result = schema.safeParse(await response.json().catch(() => undefined));
    return result.success
      ? ok(result.data)
      : err(BrowserFailures.make("invalid_response", "invalid response"));
  } catch {
    return err(BrowserFailures.make("network", "network error"));
  }
}
function failed(e: unknown): Result<never, BrowserFailure> {
  return err(
    BrowserFailures.make(
      e instanceof Error && ["AbortError", "NotAllowedError"].includes(e.name)
        ? "cancelled"
        : "ceremony",
      "passkey ceremony failed",
    ),
  );
}
export async function enrollPasskey(
  client: PasskeyClient,
  label?: string,
): Promise<Result<{ passkeyId: string }, BrowserFailure>> {
  if (!passkeySupported()) return err(BrowserFailures.make("unsupported", "WebAuthn unavailable"));
  const r = await post(client, paths.register, creationSchema);
  if (!r.ok) return r;
  try {
    const response = await startRegistration({ optionsJSON: r.value.options });
    return post(client, paths.enroll, enrolledSchema, {
      challengeId: r.value.challengeId,
      response,
      label,
    });
  } catch (e) {
    return failed(e);
  }
}
export async function loginWithPasskey(
  client: PasskeyClient,
): Promise<Result<ValidSession<string>, BrowserFailure>> {
  if (!passkeySupported()) return err(BrowserFailures.make("unsupported", "WebAuthn unavailable"));
  const r = await post(client, paths.login, requestSchema);
  if (!r.ok) return r;
  try {
    const response = await startAuthentication({ optionsJSON: r.value.options });
    return post(client, paths.verify, sessionSchema, {
      challengeId: r.value.challengeId,
      response,
    });
  } catch (e) {
    return failed(e);
  }
}
