import { randomToken } from "@keel-kit/base";
import {
  defineEnv,
  type EnvContract,
  envGroup,
  envVar,
  Secret,
  type VarGroup,
  type VarSpec,
} from "@keel-kit/env";
import { err, invariant, ok, type Result } from "@keel-kit/result";
import { z } from "zod";
import { accountService } from "./accounts.ts";
import { memoryHandoffStore } from "./handoff.ts";
import {
  type Auth,
  type AuthOptions,
  type Carrier,
  type LoginFailure,
  LoginFailures,
  type Minted,
} from "./model.ts";
import { sessionService } from "./sessions.ts";

export {
  armDevBypass,
  BypassFailures,
  type BypassRefused,
  type CookieSpec,
  DevBypass,
  sessionCookieSpec,
} from "./cookie.ts";
export { memoryHandoffStore } from "./handoff.ts";
export * from "./model.ts";
export type {
  AuthStores,
  Records,
  Row,
  StoredAccount,
  StoredLink,
  StoredSession,
} from "./storage.ts";

export type AuthEnvShape = {
  bootstrap: VarGroup<{
    IDENTIFIER: VarSpec<string, false, false>;
    PASSWORD: VarSpec<string, true, false>;
  }>;
};
const invalid = () => err(LoginFailures.make("link_invalid", "invalid link"));
export function authEnv(prefix: string): EnvContract<AuthEnvShape> {
  return defineEnv({
    prefix,
    vars: {
      bootstrap: envGroup({
        group: "bootstrap",
        vars: {
          IDENTIFIER: envVar(z.string().min(1), { description: "Initial account identifier." }),
          PASSWORD: envVar(z.string().min(1), {
            description: "Initial account password.",
            secret: true,
          }),
        },
      }),
    },
  });
}
export function createAuth<const R extends string>(o: AuthOptions<R>): Auth<R> {
  invariant(
    o.roles.length > 0 && new Set(o.roles).size === o.roles.length,
    "auth requires distinct roles",
  );
  invariant(
    ["allow", "refuse"].includes(o.credentialPolicy?.passwordAfterPasskey) &&
      typeof o.credentialPolicy?.recovery === "boolean",
    "invalid credential policy",
  );
  const accounts = accountService(o);
  const sessions = sessionService(
    o,
    (a) => accounts.expose(a),
    (a) => accounts.retired(a),
  );
  const { links } = o.stores;
  const magic = o.magicLinks;
  const signupRole = magic?.signupRole ?? (o.roles.length === 1 ? o.roles[0] : undefined);
  invariant(
    magic?.signup !== "claim" || (signupRole !== undefined && o.roles.includes(signupRole)),
    "claim signup needs a configured signup role",
  );
  if (magic)
    invariant(
      Number.isSafeInteger(magic.ttlMs) &&
        magic.ttlMs > 0 &&
        Number.isSafeInteger(magic.maxLivePerIdentifier) &&
        magic.maxLivePerIdentifier > 0 &&
        magic.maxLivePerIdentifier <= 3,
      "invalid magic link policy",
    );
  const handoffs = magic?.handoffs ?? memoryHandoffStore();
  const nonce = () => randomToken(o.random);
  const hash = (token: string) => o.crypto.hashToken(token);

  async function redeem(
    token: string,
    carrier: Carrier,
    loopback: boolean,
  ): Promise<Result<Minted<R>, LoginFailure>> {
    const row = await links.find(hash(token));
    const now = o.clock.now();
    if (!row || row.value.expiresAt <= now || (row.value.handoff === null) !== loopback)
      return invalid();
    const link = row.value;
    if (loopback && !(await links.remove(row.id, row.revision))) return invalid();
    if (!loopback && !magic) return invalid();
    let account = await o.stores.accounts.find(link.identifier);
    if (link.accountId === null) {
      const role = signupRole;
      if (account || magic?.signup !== "claim" || role === undefined) return invalid();
      const created = await accounts.api.create({ identifier: link.identifier, role });
      if (!created.ok) return invalid();
      account = await o.stores.accounts.get(created.value.accountId);
      if (
        !account ||
        !(await links.put(
          {
            ...row,
            revision: nonce(),
            value: { ...link, accountId: account.id, epoch: account.value.epoch },
          },
          row.revision,
        ))
      )
        return invalid();
    } else if (account?.id !== link.accountId || account.value.epoch !== link.epoch)
      return invalid();
    const a = account.value;
    if (a.disabled) return invalid();
    const role = await sessions.roleFor(a, link.audience);
    if (role === null) return invalid();
    if (link.handoff)
      await handoffs.approve(
        link.handoff,
        { accountId: account.id, epoch: a.epoch, audience: link.audience },
        now,
      );
    return ok(
      await sessions.mint(a, role, {
        method: loopback ? "loopback_link" : "magic_link",
        carrier,
        ...(link.audience === null ? {} : { audience: link.audience }),
      }),
    );
  }
  return {
    ...sessions.api,
    accounts: accounts.api,
    credentialPolicy: o.credentialPolicy,
    async loginWithPassword(input) {
      const checked = await accounts.verify(input);
      if (!checked.ok) return checked;
      const role = await sessions.roleFor(checked.value, input.audience ?? null);
      if (role === null)
        return err(LoginFailures.make("invalid_credentials", "invalid credentials"));
      return ok(
        await sessions.mint(checked.value, role, {
          carrier: input.carrier,
          method: "password",
          ...(input.audience === undefined ? {} : { audience: input.audience }),
          ...(input.label === undefined ? {} : { label: input.label }),
        }),
      );
    },
    magicLinks: {
      async issue(raw, audience) {
        const ticket = nonce(),
          decoy = { ticket, delivery: null };
        const identifier = accounts.normalize(raw);
        if (!magic || !identifier) return decoy;
        const a = (await o.stores.accounts.find(identifier))?.value;
        if (a?.disabled || (!a && magic.signup === "off")) return decoy;
        const now = o.clock.now(),
          expiresAt = now + magic.ttlMs;
        const token = nonce(),
          handoff = hash(ticket),
          owner = hash(identifier);
        for (let slot = 0; slot < magic.maxLivePerIdentifier; slot++) {
          const id = "magic:" + owner + ":" + String(slot);
          const old = await links.get(id);
          if (old && (old.value.expiresAt > now || !(await links.remove(id, old.revision))))
            continue;
          const revision = nonce();
          if (
            !(await links.put({
              id,
              revision,
              lookup: hash(token),
              owner,
              value: {
                identifier,
                accountId: a?.accountId ?? null,
                epoch: a?.epoch ?? null,
                audience: audience ?? null,
                handoff,
                expiresAt,
              },
            }))
          )
            continue;
          if (await handoffs.reserve(handoff, expiresAt, now))
            return { ticket, delivery: new Secret(token) };
          await links.remove(id, revision);
          return decoy;
        }
        return decoy;
      },
      redeem: (token, carrier) => redeem(token, carrier, false),
      async poll(ticket) {
        const ready = await handoffs.take(hash(ticket), o.clock.now());
        if (!ready) return null;
        const a = (await o.stores.accounts.get(ready.accountId))?.value;
        if (!a || a.disabled || a.epoch !== ready.epoch) return null;
        const role = await sessions.roleFor(a, ready.audience);
        if (role === null) return null;
        return sessions.mint(a, role, {
          method: "magic_link",
          carrier: "bearer",
          ...(ready.audience === null ? {} : { audience: ready.audience }),
        });
      },
    },
    loopbackLinks: {
      async issue(id, ttlMs = 60000) {
        const a = (await o.stores.accounts.get(id))?.value;
        invariant(
          a && !a.disabled && Number.isSafeInteger(ttlMs) && ttlMs > 0,
          "invalid loopback grant",
        );
        const token = nonce();
        invariant(
          await links.put({
            id: nonce(),
            owner: id,
            revision: nonce(),
            lookup: hash(token),
            value: {
              accountId: id,
              identifier: a.identifier,
              epoch: a.epoch,
              expiresAt: o.clock.now() + ttlMs,
              audience: null,
              handoff: null,
            },
          }),
          "duplicate link",
        );
        return token;
      },
      redeem: (token, carrier) => redeem(token, carrier, true),
    },
    maintenance: () => ({
      name: "auth",
      intervalMs: 60000,
      async run() {
        const now = o.clock.now();
        await sessions.prune(now);
        await handoffs.prune(now);
        for (const row of await links.list())
          if (row.value.expiresAt <= now) await links.remove(row.id, row.revision);
      },
    }),
    lockoutCheck: () => ({
      name: "auth-lockout",
      gatesReadiness: false,
      async status() {
        if (
          (await o.stores.accounts.list()).some(
            ({ value: a }) => !a.disabled && (a.password || a.passkeyCount > 0 || magic),
          )
        )
          return "ok";
        o.logger?.warn("auth.lockout");
        return "failed";
      },
    }),
  };
}
export { ddl as recordDdl, type Query as RecordQuery, recordFactory } from "./storage.ts";
