import type { Auth } from "@keel-kit/auth";
import { type AuthEnv, mount, requireSession } from "@keel-kit/auth/hono";
import { checkOrigin, isJsonContentType, readJson } from "@keel-kit/http-guard";
import { Hono } from "hono";
import {
  authenticationSchema,
  passkeyPaths as paths,
  registrationSchema,
  revokeSchema,
} from "./contract.ts";
import type { Passkeys } from "./index.ts";
export function passkeyRoutes<R extends string>(
  keys: Passkeys<R>,
  { auth }: { auth: Auth<R> },
): Hono<AuthEnv<R>> {
  const routes = new Hono<AuthEnv<R>>();
  routes.use("*", async (c, next) => {
    c.header("Cache-Control", "no-store");
    const req = c.req.raw;
    if (
      !checkOrigin(req, { expect: { kind: "request-host" }, ambientCredential: true }).ok ||
      !auth.supportsCookie(req) ||
      (req.method === "POST" && !isJsonContentType(req.headers))
    )
      return c.json({ error: "forbidden" }, 403);
    return next();
  });
  routes.post(paths.login, async (c) => c.json(await keys.startLogin()));
  routes.post(paths.verify, async (c) => {
    const body = await readJson(c.req.raw, 65536, authenticationSchema);
    if (!body.ok) return c.json({ error: "invalid" }, 400);
    const audience = auth.audienceOf(c.req.raw);
    const result = await keys.finishLogin({
      ...body.value,
      carrier: "cookie",
      rateKey: c.get("rateKey") ?? "unscoped",
      ...(audience === null ? {} : { audience }),
    });
    if (!result.ok)
      return c.json({ error: result.error.kind }, result.error.kind === "rate_limited" ? 429 : 401);
    c.header("Set-Cookie", auth.cookie.set(result.value.token), { append: true });
    return c.json(result.value.session);
  });
  routes.use("*", mount(auth), requireSession<R>());
  routes.post(paths.register, async (c) => {
    const s = c.get("session");
    if (!s) return c.json({ error: "unauthorized" }, 401);
    const r = await keys.startRegistration(s);
    return r.ok ? c.json(r.value) : c.json({ error: r.error.kind }, 403);
  });
  routes.post(paths.enroll, async (c) => {
    const s = c.get("session"),
      body = await readJson(c.req.raw, 65536, registrationSchema);
    if (!body.ok || !s) return c.json({ error: "invalid" }, 400);
    const { challengeId, response, label } = body.value;
    const r = await keys.finishRegistration(s, challengeId, response, label);
    return r.ok ? c.json(r.value) : c.json({ error: r.error.kind }, 400);
  });
  routes.get(paths.list, async (c) => {
    const s = c.get("session");
    return s ? c.json(await keys.list(s.accountId)) : c.json({ error: "unauthorized" }, 401);
  });
  routes.post(paths.revoke, async (c) => {
    const s = c.get("session"),
      body = await readJson(c.req.raw, 4096, revokeSchema);
    if (!body.ok || !s) return c.json({ error: "invalid" }, 400);
    const r = await keys.revoke(s, body.value.id);
    return r.ok
      ? c.body(null, 204)
      : c.json({ error: r.error.kind }, r.error.kind === "not_found" ? 404 : 403);
  });
  return routes;
}
