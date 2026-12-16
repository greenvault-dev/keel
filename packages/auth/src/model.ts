import type { Clock, LimitRule, Random, RateLimiter } from "@keel-kit/base";
import type { Secret } from "@keel-kit/env";
import type { Component, PeriodicTask } from "@keel-kit/lifecycle";
import type { Logger } from "@keel-kit/log";
import { defineFailures, type FailureOf, type Failures, type Result } from "@keel-kit/result";
import { z } from "zod";
import type { CookieSpec, DevBypass } from "./cookie.ts";
import type { AuthStores } from "./storage.ts";

export const MAX_IDENTIFIER_LENGTH = 512;
export type AuthMethod = (typeof AUTH_METHODS)[number];
export type Carrier = (typeof CARRIERS)[number];
export interface Account<R extends string = string> {
  accountId: string;
  identifier: string;
  role: R;
  disabled: boolean;
  passkeyCount: number;
}
export interface AccountInput {
  identifier: string;
  role: string;
  password?: Secret;
}
export const AccountFailures: Failures<{
  identifier_taken: {};
  invalid_identifier: {};
  unknown_role: {};
  unknown_account: {};
}> = defineFailures({
  identifier_taken: z.object({}),
  invalid_identifier: z.object({}),
  unknown_role: z.object({}),
  unknown_account: z.object({}),
});
export type AccountFailure = FailureOf<typeof AccountFailures>;
export type AccountResult<R extends string> = Promise<Result<Account<R>, AccountFailure>>;
export interface AccountsApi<R extends string> {
  create(input: AccountInput): AccountResult<R>;
  ensure(input: AccountInput): AccountResult<R>;
  get(id: string): Promise<Account<R> | null>;
  find(identifier: string): Promise<Account<R> | null>;
  setPassword(id: string, password: Secret): AccountResult<R>;
  setRole(id: string, role: string): AccountResult<R>;
  setPasskeyCount(id: string, count: number): AccountResult<R>;
  disable(id: string, disabled?: boolean): AccountResult<R>;
  list(): Promise<Account<R>[]>;
}
export interface Minted<R extends string> {
  token: string;
  session: ValidSession<R>;
}
export interface SessionSummary extends Omit<ValidSession<string>, "role"> {
  createdAt: number;
  lastUsedAt: number;
  label: string | null;
  expiresAt: number | null;
}
type Limit = Pick<LimitRule, "limit" | "windowMs">;
export interface LoginLimits {
  source: Limit;
  identifier: Limit;
  pair: Limit;
}
export interface Handoff {
  accountId: string;
  epoch: string;
  audience: string | null;
}
export interface HandoffStore {
  reserve(hash: string, expiresAt: number, now: number): Promise<boolean>;
  approve(hash: string, approval: Handoff, now: number): Promise<void>;
  take(hash: string, now: number): Promise<Handoff | null>;
  prune(now: number): Promise<void>;
}
export interface MagicTicket {
  ticket: string;
  delivery: Secret | null;
}
export interface MagicLinksApi<R extends string> {
  issue(identifier: string, audience?: string): Promise<MagicTicket>;
  redeem(token: string, carrier: Carrier): Promise<Result<Minted<R>, LoginFailure>>;
  poll(ticket: string): Promise<Minted<R> | null>;
}
export const AUTH_METHODS = [
  "password",
  "passkey",
  "magic_link",
  "loopback_link",
  "dev_bypass",
  "device",
  "capability",
] as const;
export const CARRIERS = ["cookie", "bearer"] as const;
export interface SessionPolicy {
  idleTtlMs: number | null;
  absoluteTtlMs: number | null;
  touchThrottleMs: number;
}
export interface ValidSession<R extends string> {
  accountId: string;
  sessionId: string;
  role: R;
  method: AuthMethod;
  carrier: Carrier;
  audience: string | null;
  parentSessionId: string | null;
}
export const LoginFailures: Failures<{
  invalid_credentials: {};
  rate_limited: { retryAfterMs: number };
  password_disabled: {};
  account_disabled: {};
  link_invalid: {};
}> = defineFailures({
  invalid_credentials: z.object({}),
  rate_limited: z.object({ retryAfterMs: z.number() }),
  password_disabled: z.object({}),
  account_disabled: z.object({}),
  link_invalid: z.object({}),
});
export type LoginFailure = FailureOf<typeof LoginFailures>;
export const AuthFailures: Failures<{
  unauthenticated: { reason: "none" | "unknown" | "expired" | "revoked" };
  ambiguous_auth: {};
  wrong_audience: {};
  no_access: {};
}> = defineFailures({
  unauthenticated: z.object({ reason: z.enum(["none", "unknown", "expired", "revoked"]) }),
  ambiguous_auth: z.object({}),
  wrong_audience: z.object({}),
  no_access: z.object({}),
});
export type AuthFailure = FailureOf<typeof AuthFailures>;
export interface AuthCrypto {
  hashPassword(p: Secret): Promise<string>;
  verifyPassword(p: Secret, phc: string): Promise<{ ok: boolean; needsRehash: boolean }>;
  hashToken(t: string): string;
}
export type CookieScope =
  | { kind: "host" }
  | { kind: "domain"; domain: string }
  | { kind: "loopback" };
export interface AuthOptions<R extends string> {
  roles: readonly R[];
  stores: AuthStores;
  crypto: AuthCrypto;
  limiter: RateLimiter;
  clock: Clock;
  random: Random;
  logger?: Logger;
  sessions: {
    default: SessionPolicy;
    byMethod?: Partial<Record<AuthMethod, SessionPolicy>>;
    bearerPrefix?: string;
  };
  credentialPolicy: { passwordAfterPasskey: "allow" | "refuse"; recovery: boolean };
  http: {
    cookie: CookieSpec;
    bearerOnlyHosts?: readonly string[];
    audienceOf?(req: Request): string | null;
    devBypass?: DevBypass;
  };
  normalizeIdentifier?(raw: string): string | null;
  resolveRole?(a: Account<R>, c: { audience: string | null }): R | null | Promise<R | null>;
  magicLinks?: {
    ttlMs: number;
    maxLivePerIdentifier: number;
    signup: "off" | "claim";
    signupRole?: R;
    handoffs?: HandoffStore;
  };
  loginLimits?: LoginLimits;
}
export interface Auth<R extends string> {
  cookie: CookieSpec;
  audienceOf(req: Request): string | null;
  validateImportedBearer(token: Secret): Promise<Result<ValidSession<R>, AuthFailure>>;
  hasPolicy(method: AuthMethod): boolean;
  credentialPolicy: AuthOptions<R>["credentialPolicy"];
  supportsCookie(req: Request): boolean;
  authenticate(
    req: Request,
    o?: { touch?: boolean },
  ): Promise<Result<ValidSession<R>, AuthFailure>>;
  ambientCredential(req: Request): boolean; // answers http-guard
  validate(
    token: string,
    o?: { touch?: boolean; audience?: string | null },
  ): Promise<Result<ValidSession<R>, AuthFailure>>;
  loginWithPassword(i: {
    identifier: string;
    password: Secret;
    rateKey: string;
    carrier: Carrier;
    audience?: string;
    label?: string;
  }): Promise<Result<Minted<R>, LoginFailure>>;
  mintSession(
    accountId: string,
    i: {
      method: AuthMethod;
      carrier: Carrier;
      audience?: string;
      label?: string;
      importToken?: Secret;
    },
  ): Promise<Minted<R>>;
  revoke(accountId: string, sessionId: string): Promise<boolean>; // cascades to child capabilities
  revokeAll(accountId: string, o?: { except?: string }): Promise<string[]>;
  listSessions(accountId: string): Promise<SessionSummary[]>;
  accounts: AccountsApi<R>;
  capabilities: {
    mint(
      parent: ValidSession<R>,
      i: { audience: string; ttlMs?: number; label?: string },
    ): Promise<string>;
  };
  magicLinks: MagicLinksApi<R>; // issue (decoy ticket when refused), redeem, poll (handed over once)
  loopbackLinks: {
    issue(accountId: string, ttlMs?: number): Promise<string>;
    redeem(token: string, carrier: Carrier): Promise<Result<Minted<R>, LoginFailure>>;
  };
  maintenance(): PeriodicTask;
  lockoutCheck(): Component;
}
