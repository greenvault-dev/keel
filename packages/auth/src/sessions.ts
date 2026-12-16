import { decodeBase64url, randomToken } from "@keel-kit/base";
import { err, invariant, ok, type Result } from "@keel-kit/result";
import { armed, local } from "./cookie.ts";
import {
  type Account,
  type Auth,
  type AuthFailure,
  AuthFailures,
  type AuthMethod,
  type AuthOptions,
  type Carrier,
  type Minted,
  type ValidSession,
} from "./model.ts";
import type { StoredAccount, StoredSession } from "./storage.ts";

type MintInput = Parameters<Auth<string>["mintSession"]>[1];
const missing = (reason: "none" | "expired" | "unknown" | "revoked") =>
  err(AuthFailures.make("unauthenticated", "session required", { reason }));
const denied = () => err(AuthFailures.make("no_access", "no access"));
export function sessionService<R extends string>(
  o: AuthOptions<R>,
  expose: (a: StoredAccount) => Account<R>,
  retired: (a: StoredAccount) => boolean,
): {
  api: SessionApi<R>;
  mint(a: StoredAccount, role: R, input: MintInput): Promise<Minted<R>>;
  prune(now: number): Promise<void>;
  roleFor(a: StoredAccount, audience: string | null): Promise<R | null>;
} {
  const { sessions: store, accounts } = o.stores;
  const { cookie, devBypass } = o.http;
  const nonce = () => randomToken(o.random);
  const prefix = o.sessions.bearerPrefix ?? "";
  invariant(/^[A-Za-z0-9._~-]*$/.test(prefix), "invalid bearer prefix");
  const policy = (method: AuthMethod) => o.sessions.byMethod?.[method] ?? o.sessions.default;
  for (const p of [o.sessions.default, ...Object.values(o.sessions.byMethod ?? {})]) {
    for (const ttl of [p.idleTtlMs, p.absoluteTtlMs])
      invariant(ttl === null || (Number.isSafeInteger(ttl) && ttl > 0), "invalid session ttl");
    invariant(
      Number.isSafeInteger(p.touchThrottleMs) && p.touchThrottleMs >= 0,
      "invalid touch throttle",
    );
  }
  const audienceOf = (req: Request) => o.http.audienceOf?.(req) ?? null;
  const supportsCookie = (req: Request) => {
    const url = new URL(req.url);
    return (
      (cookie.scope.kind !== "loopback" || local(url.hostname)) &&
      !o.http.bearerOnlyHosts?.some(
        (h) => h.toLowerCase() === url.hostname || h.toLowerCase() === url.host,
      )
    );
  };
  function deadline(s: StoredSession): number {
    const p = policy(s.method);
    return Math.min(
      s.expiresAt ?? Infinity,
      s.lastUsedAt + (p.idleTtlMs ?? Infinity),
      s.createdAt + (p.absoluteTtlMs ?? Infinity),
    );
  }
  function valid(s: StoredSession, role: R): ValidSession<R> {
    const { accountId, sessionId, method, carrier, audience, parentSessionId } = s;
    return { accountId, sessionId, method, carrier, audience, parentSessionId, role };
  }
  async function roleFor(a: StoredAccount, audience: string | null) {
    const account = expose(a);
    const role = o.resolveRole ? await o.resolveRole(account, { audience }) : account.role;
    return role !== null && o.roles.includes(role) ? role : null;
  }
  async function mint(
    a: StoredAccount,
    i: MintInput,
    resolvedRole: R | undefined,
    parentSessionId: string | null = null,
    ttlMs?: number,
  ): Promise<Minted<R>> {
    invariant(
      !a.disabled &&
        (i.method === "capability") === (parentSessionId !== null) &&
        i.method !== "dev_bypass",
      "invalid session grant",
    );
    invariant(
      ttlMs === undefined || (Number.isSafeInteger(ttlMs) && ttlMs > 0),
      "invalid grant ttl",
    );
    const now = o.clock.now(),
      id = nonce(),
      value = i.importToken?.reveal() ?? nonce();
    invariant(
      /^[\w-]{43}$/.test(value) && decodeBase64url(value)?.length === 32,
      "expected a 32-byte token",
    );
    const token = i.carrier === "bearer" ? prefix + value : value;
    const s: StoredSession = {
      accountId: a.accountId,
      sessionId: id,
      method: i.method,
      carrier: i.carrier,
      audience: i.audience ?? null,
      parentSessionId,
      epoch: a.epoch,
      createdAt: now,
      lastUsedAt: now,
      expiresAt: ttlMs === undefined ? null : now + ttlMs,
      label: i.label ?? null,
      revoked: false,
    };
    const role = resolvedRole ?? (await roleFor(a, s.audience));
    invariant(role !== null, "account has no access to this audience");
    invariant(
      await store.put({
        id,
        lookup: o.crypto.hashToken(token),
        owner: a.accountId,
        revision: nonce(),
        value: s,
      }),
      "duplicate session",
    );
    return { token, session: valid(s, role) };
  }

  async function parentDeadline(s: StoredSession): Promise<number> {
    if (s.parentSessionId === null) return Infinity;
    const p = (await store.get(s.parentSessionId))?.value;
    if (
      !p ||
      p.accountId !== s.accountId ||
      p.epoch !== s.epoch ||
      p.revoked ||
      p.parentSessionId !== null
    )
      return -Infinity;
    return deadline(p);
  }
  async function validate(
    token: string,
    options: { touch?: boolean; audience?: string | null } = {},
    carrier?: Carrier,
  ): Promise<Result<ValidSession<R>, AuthFailure>> {
    const row = await store.find(o.crypto.hashToken(token));
    if (!row || (carrier && row.value.carrier !== carrier)) return missing("unknown");
    const s = row.value,
      now = o.clock.now();
    if (s.revoked) return missing("revoked");
    if (now >= deadline(s)) return missing("expired");
    if (s.audience !== (options.audience ?? null))
      return err(AuthFailures.make("wrong_audience", "wrong audience"));
    const a = (await accounts.get(s.accountId))?.value;
    if (!a || a.disabled) return denied();
    if (a.epoch !== s.epoch || now >= (await parentDeadline(s))) return missing("revoked");
    if (retired(a)) {
      const root = s.parentSessionId === null ? s : (await store.get(s.parentSessionId))?.value;
      if (root?.method === "password") {
        await api.revoke(s.accountId, root.sessionId);
        return missing("revoked");
      }
    }
    const role = await roleFor(a, s.audience);
    if (role === null) return denied();
    if (
      options.touch !== false &&
      now - s.lastUsedAt >= policy(s.method).touchThrottleMs &&
      now > s.lastUsedAt
    ) {
      if (
        !(await store.put(
          { ...row, revision: nonce(), value: { ...s, lastUsedAt: now } },
          row.revision,
        ))
      )
        return validate(token, { ...options, touch: false }, carrier);
    }
    return ok(valid(s, role));
  }
  async function revokeOne(id: string, owner: string): Promise<boolean> {
    for (;;) {
      const row = await store.get(id);
      if (!row || row.owner !== owner || row.value.revoked) return false;
      if (
        await store.put(
          { ...row, revision: nonce(), value: { ...row.value, revoked: true } },
          row.revision,
        )
      )
        return true;
    }
  }
  const api: SessionApi<R> = {
    validate,
    cookie,
    audienceOf,
    supportsCookie,
    validateImportedBearer: (token) =>
      validate(prefix + token.reveal(), { touch: false }, "bearer"),
    hasPolicy: (method) => o.sessions.byMethod?.[method] !== undefined,
    ambientCredential: (req) => supportsCookie(req) && cookie.read(req).length > 0,
    async authenticate(req, opts) {
      const cookies = supportsCookie(req) ? cookie.read(req) : [];
      const header = req.headers.get("authorization");
      if (cookies.length > 1 || (cookies.length && header !== null) || header?.includes(","))
        return err(AuthFailures.make("ambiguous_auth", "multiple credentials"));
      const audience = audienceOf(req);
      if (header !== null) {
        const token = /^Bearer +([^\s,]+)$/i.exec(header)?.[1];
        return token && token.startsWith(prefix)
          ? validate(token, { ...opts, audience }, "bearer")
          : missing("unknown");
      }
      if (cookies[0] !== undefined) return validate(cookies[0], { ...opts, audience }, "cookie");
      if (
        devBypass &&
        armed(devBypass, cookie) &&
        supportsCookie(req) &&
        local(new URL(req.url).hostname)
      ) {
        const account = (await accounts.get(devBypass.accountId))?.value;
        if (!account || account.disabled) return denied();
        const role = await roleFor(account, audience);
        return role === null
          ? denied()
          : ok({
              accountId: account.accountId,
              sessionId: "dev_bypass",
              method: "dev_bypass",
              carrier: "cookie",
              audience,
              parentSessionId: null,
              role,
            });
      }
      return missing("none");
    },
    async mintSession(id, input) {
      const a = await accounts.get(id);
      invariant(a, "unknown account");
      return mint(a.value, input, undefined);
    },
    capabilities: {
      async mint(parent, input) {
        const a = await accounts.get(parent.accountId);
        const p = (await store.get(parent.sessionId))?.value;
        invariant(
          input.audience.length > 0 &&
            a &&
            p &&
            p.accountId === a.id &&
            p.epoch === a.value.epoch &&
            p.parentSessionId === null &&
            !p.revoked &&
            o.clock.now() < deadline(p),
          "invalid capability parent",
        );
        return (
          await mint(
            a.value,
            {
              audience: input.audience,
              ...(input.label === undefined ? {} : { label: input.label }),
              method: "capability",
              carrier: "bearer",
            },
            undefined,
            parent.sessionId,
            input.ttlMs,
          )
        ).token;
      },
    },
    async revoke(owner, id) {
      if (!(await revokeOne(id, owner))) return false;
      for (const row of await store.list(owner))
        if (row.value.parentSessionId === id) await revokeOne(row.id, owner);
      return true;
    },
    async revokeAll(owner, options) {
      const revoked: string[] = [];
      for (const row of await store.list(owner))
        if (
          (row.id !== options?.except || row.value.parentSessionId !== null) &&
          (await revokeOne(row.id, owner))
        )
          revoked.push(row.id);
      return revoked;
    },
    async listSessions(owner) {
      const a = (await accounts.get(owner))?.value;
      if (!a || a.disabled) return [];
      const now = o.clock.now(),
        sessions = [];
      for (const { value } of await store.list(owner)) {
        const { epoch, revoked, ...summary } = value;
        if (revoked || epoch !== a.epoch) continue;
        const expiresAt = Math.min(deadline(value), await parentDeadline(value));
        if (now < expiresAt)
          sessions.push({ ...summary, expiresAt: Number.isFinite(expiresAt) ? expiresAt : null });
      }
      return sessions;
    },
  };
  async function prune(now: number) {
    for (const row of await store.list()) {
      const s = row.value;
      if (
        s.revoked ||
        now >= deadline(s) ||
        (await accounts.get(s.accountId))?.value.epoch !== s.epoch ||
        now >= (await parentDeadline(s))
      )
        await store.remove(row.id, row.revision);
    }
  }
  return { api, mint: (a, role, input) => mint(a, input, role), prune, roleFor };
}

type SessionApi<R extends string> = Pick<
  Auth<R>,
  | "validate"
  | "revoke"
  | "revokeAll"
  | "listSessions"
  | "mintSession"
  | "capabilities"
  | "authenticate"
  | "cookie"
  | "audienceOf"
  | "supportsCookie"
  | "ambientCredential"
  | "validateImportedBearer"
  | "hasPolicy"
>;
