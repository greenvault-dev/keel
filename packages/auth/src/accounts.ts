import { randomToken } from "@keel-kit/base";
import { Secret } from "@keel-kit/env";
import { err, invariant, ok, type Result } from "@keel-kit/result";
import {
  type Account,
  AccountFailures,
  type AccountInput,
  type AccountResult,
  type AccountsApi,
  type Auth,
  type AuthOptions,
  type LoginFailure,
  LoginFailures,
  MAX_IDENTIFIER_LENGTH,
} from "./model.ts";
import type { Row, StoredAccount } from "./storage.ts";

const unknown = () => err(AccountFailures.make("unknown_role", "unknown role"));
const taken = () => err(AccountFailures.make("identifier_taken", "identifier taken"));
const invalid = () => err(LoginFailures.make("invalid_credentials", "invalid credentials"));
export function accountService<R extends string>(
  o: AuthOptions<R>,
): {
  api: AccountsApi<R>;
  verify(
    input: Parameters<Auth<R>["loginWithPassword"]>[0],
  ): Promise<Result<StoredAccount, LoginFailure>>;
  normalize(raw: string): string | null;
  expose(a: StoredAccount): Account<R>;
  retired(a: StoredAccount): boolean;
} {
  const store = o.stores.accounts;
  const nonce = () => randomToken(o.random);
  const normalize = (raw: string) => {
    const id = o.normalizeIdentifier ? o.normalizeIdentifier(raw) : raw.trim().toLowerCase();
    return id && id.length <= MAX_IDENTIFIER_LENGTH && !id.includes("\0") ? id : null;
  };
  const roleOf = (role: string) => o.roles.find((r) => r === role);
  function expose(a: StoredAccount): Account<R> {
    const role = roleOf(a.role);
    invariant(role !== undefined, "unconfigured account role");
    return {
      accountId: a.accountId,
      role,
      identifier: a.identifier,
      disabled: a.disabled,
      passkeyCount: a.passkeyCount,
    };
  }
  async function find(raw: string) {
    const id = normalize(raw);
    return id ? store.find(id) : null;
  }

  async function change(
    id: string,
    patch: (a: StoredAccount) => Promise<StoredAccount> | StoredAccount,
  ): AccountResult<R> {
    for (;;) {
      const row = await store.get(id);
      if (!row) return err(AccountFailures.make("unknown_account", "unknown account"));
      const value = await patch(row.value);
      if (
        value === row.value ||
        (await store.put({ ...row, revision: nonce(), value }, row.revision))
      )
        return ok(expose(value));
    }
  }
  async function create(input: AccountInput, ensure = false): AccountResult<R> {
    const identifier = normalize(input.identifier);
    if (!identifier) return err(AccountFailures.make("invalid_identifier", "invalid identifier"));
    const role = roleOf(input.role);
    if (role === undefined) return unknown();

    const old = await store.find(identifier);
    if (old) {
      if (!ensure) return taken();
      return change(old.id, async (a) => {
        const same =
          !input.password ||
          (a.password && (await o.crypto.verifyPassword(input.password, a.password)).ok);
        if (same && role === a.role) return a;
        return {
          ...a,
          role,
          ...(!same && input.password
            ? { password: await o.crypto.hashPassword(input.password), epoch: nonce() }
            : {}),
        };
      });
    }
    const id = nonce();
    const value = {
      identifier,
      accountId: id,
      role,
      password: input.password ? await o.crypto.hashPassword(input.password) : null,
      epoch: nonce(),
      disabled: false,
      passkeyCount: 0,
    };
    if (await store.put({ id, lookup: identifier, owner: id, revision: nonce(), value }))
      return ok(expose(value));
    return ensure ? create(input, true) : taken();
  }
  const api: AccountsApi<R> = {
    create: (input) => create(input),
    ensure: (input) => create(input, true),
    async get(id) {
      const row = await store.get(id);
      return row ? expose(row.value) : null;
    },
    async find(raw) {
      const row = await find(raw);
      return row ? expose(row.value) : null;
    },
    async list() {
      return (await store.list()).map((r) => expose(r.value));
    },
    async setRole(id, role) {
      if (roleOf(role) === undefined) return unknown();
      return change(id, (a) => ({ ...a, role }));
    },
    setPassword: (id, password) =>
      change(id, async (a) => ({
        ...a,
        password: await o.crypto.hashPassword(password),
        epoch: nonce(),
      })),
    disable: (id, disabled = true) => change(id, (a) => ({ ...a, disabled, epoch: nonce() })),
    setPasskeyCount(id, count) {
      invariant(Number.isSafeInteger(count) && count >= 0, "invalid passkey count");
      return change(id, (a) => ({ ...a, passkeyCount: count }));
    },
  };
  const retired = (a: StoredAccount) =>
    a.passkeyCount > 0 &&
    o.credentialPolicy.passwordAfterPasskey === "refuse" &&
    !o.credentialPolicy.recovery;
  let dummy: Promise<string> | undefined;
  async function verify(
    input: Parameters<Auth<R>["loginWithPassword"]>[0],
  ): Promise<Result<StoredAccount, LoginFailure>> {
    const identifier = normalize(input.identifier);
    const limits = o.loginLimits ?? {
      source: { limit: 30, windowMs: 60000 },
      identifier: { limit: 15, windowMs: 60000 },
      pair: { limit: 5, windowMs: 60000 },
    };
    const ticket = await o.limiter.take([
      { name: "auth.source", key: input.rateKey, ...limits.source },
      { name: "auth.identifier", key: o.crypto.hashToken(identifier ?? ""), ...limits.identifier },
      {
        name: "auth.pair",
        key: o.crypto.hashToken(JSON.stringify([input.rateKey, identifier])),
        ...limits.pair,
      },
    ]);
    if (!ticket.ok)
      return err(
        LoginFailures.make("rate_limited", "too many attempts", {
          retryAfterMs: ticket.error.retryAfterMs,
        }),
      );
    const row = identifier ? await store.find(identifier) : null;
    const a = row?.value;
    const phc = a?.password ?? (await (dummy ??= o.crypto.hashPassword(new Secret(nonce()))));
    const checked = await o.crypto.verifyPassword(input.password, phc);

    if (!checked.ok || !a?.password || !row) return invalid();
    if (a.disabled) return err(LoginFailures.make("account_disabled", "account disabled"));
    if (retired(a)) return err(LoginFailures.make("password_disabled", "use a passkey"));
    if (checked.needsRehash) {
      const update: Row<StoredAccount> = {
        ...row,
        revision: nonce(),
        value: { ...a, password: await o.crypto.hashPassword(input.password) },
      };
      if (!(await store.put(update, row.revision))) return invalid();
    } else if ((await store.get(row.id))?.revision !== row.revision) return invalid();
    await o.limiter.refund(ticket.value);
    return ok(a);
  }
  return { api, verify, normalize, expose, retired };
}
