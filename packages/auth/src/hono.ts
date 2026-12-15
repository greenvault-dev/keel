import { Secret } from "@keel-kit/env";
import { checkOrigin, httpFailure, isJsonContentType, readJson } from "@keel-kit/http-guard";
import type { HttpGuardVariables } from "@keel-kit/http-guard/hono";
import { toErrorBody } from "@keel-kit/result/http";
import { type Context, Hono, type MiddlewareHandler } from "hono";
import { authPaths, passwordSchema } from "./contract.ts";
import type { Auth, AuthFailure, ValidSession } from "./model.ts";

export interface AuthEnv<R extends string = string> {
  Variables: HttpGuardVariables & {
    session: ValidSession<R> | null;
    authFailure: AuthFailure | null;
  };
}
function clear<R extends string>(c: Context<AuthEnv<R>>, auth: Auth<R>) {
  for (const header of auth.cookie.clear()) c.header("Set-Cookie", header, { append: true });
}
export function mount<R extends string>(auth: Auth<R>): MiddlewareHandler<AuthEnv<R>> {
  return async (c, next) => {
    const result = await auth.authenticate(c.req.raw);
    c.set("session", result.ok ? result.value : null);
    c.set("authFailure", result.ok ? null : result.error);
    if (
      !result.ok &&
      ["wrong_audience", "no_access"].includes(result.error.kind) &&
      auth.ambientCredential(c.req.raw)
    )
      clear(c, auth);
    return next();
  };
}
function refusal<R extends string>(c: Context<AuthEnv<R>>, forbidden: boolean) {
  return c.json(
    toErrorBody(httpFailure(forbidden ? "forbidden" : "unauthorized"), {
      requestId: c.get("requestId"),
    }),
    forbidden ? 403 : 401,
  );
}
export function requireSession<R extends string = string>(): MiddlewareHandler<AuthEnv<R>> {
  return async (c, next) => {
    if (!c.get("session"))
      return refusal(c, ["wrong_audience", "no_access"].includes(c.get("authFailure")?.kind ?? ""));
    return next();
  };
}
export function requireRole<R extends string>(
  ...roles: readonly R[]
): MiddlewareHandler<AuthEnv<R>> {
  return async (c, next) => {
    const session = c.get("session");
    if (!session || !roles.includes(session.role)) return refusal(c, !!session);
    return next();
  };
}
/** Mount behind http-guard. No route returns a cookie credential in JSON. */
export function authRoutes<R extends string>(auth: Auth<R>): Hono<AuthEnv<R>> {
  const routes = new Hono<AuthEnv<R>>();
  routes.use("*", async (c, next) => {
    c.header("Cache-Control", "no-store");
    if (!checkOrigin(c.req.raw, { expect: { kind: "request-host" }, ambientCredential: true }).ok)
      return refusal(c, true);
    return next();
  });
  routes.post(authPaths.login, async (c) => {
    const req = c.req.raw;
    if (!auth.supportsCookie(req) || !isJsonContentType(req.headers)) return refusal(c, true);
    const parsed = await readJson(req, 32768, passwordSchema);
    if (!parsed.ok)
      return c.json(toErrorBody(parsed.error), parsed.error.kind === "body_too_large" ? 413 : 400);
    const audience = auth.audienceOf(req);
    const login = await auth.loginWithPassword({
      identifier: parsed.value.identifier,
      password: new Secret(parsed.value.password),
      rateKey: c.get("rateKey") ?? "unscoped",
      carrier: "cookie",
      ...(audience === null ? {} : { audience }),
    });
    if (!login.ok) {
      if (login.error.kind === "rate_limited") {
        const retryAfterSeconds = Math.ceil(login.error.retryAfterMs / 1000);
        c.header("Retry-After", String(retryAfterSeconds));
        return c.json({ ...toErrorBody(login.error), retryAfterSeconds }, 429);
      }
      return c.json(toErrorBody(login.error), 401);
    }
    c.header("Set-Cookie", auth.cookie.set(login.value.token), { append: true });
    return c.json(login.value.session);
  });
  routes.get(authPaths.session, mount(auth), requireSession<R>(), (c) => c.json(c.get("session")));
  routes.post(authPaths.logout, mount(auth), async (c) => {
    const session = c.get("session");
    if (session) await auth.revoke(session.accountId, session.sessionId);
    if (auth.supportsCookie(c.req.raw)) clear(c, auth);
    return c.body(null, 204);
  });
  return routes;
}
