import type { Auth, ValidSession } from "@keel-kit/auth";
import {
  type Clock,
  createKeyedLane,
  type Random,
  type RateLimiter,
  randomToken,
} from "@keel-kit/base";
import type { Secret } from "@keel-kit/env";
import type { PeriodicTask } from "@keel-kit/lifecycle";
import type { Logger } from "@keel-kit/log";
import {
  defineFailures,
  err,
  type FailureOf,
  type Failures,
  invariant,
  ok,
  type Result,
} from "@keel-kit/result";
import { z } from "zod";
import { hashPairingCode, normalizePairingCode } from "./code.ts";
import {
  codeDigest,
  type DeviceRow,
  type PairingRequestRow,
  type PairingStores,
  type Replaces,
  replacement,
} from "./storage.ts";

export {
  DEVICE_SOURCES,
  type DeviceRow,
  type DeviceUpsert,
  type NewPairingRequest,
  type PairingRequestRow,
  type PairingStores,
  REPLACES,
  type Replaces,
} from "./storage.ts";
export const PAIRING_CLOSE_REASONS = ["declined", "expired", "capacity", "unavailable"] as const;
export type PairingCloseReason = (typeof PAIRING_CLOSE_REASONS)[number];
export const PairingFailures: Failures<{
  invalid_code: {};
  not_found: {};
  gone: {};
  owned_elsewhere: {};
  invalid_name: {};
}> = defineFailures({
  invalid_code: z.object({}),
  not_found: z.object({}),
  gone: z.object({}),
  owned_elsewhere: z.object({}),
  invalid_name: z.object({}),
});
export type PairingFailure = FailureOf<typeof PairingFailures>;
export const PairingRequestFailures: Failures<{
  capacity: {};
  rate_limited: { retryAfterMs: number };
}> = defineFailures({
  capacity: z.object({}),
  rate_limited: z.object({ retryAfterMs: z.number() }),
});
export type PairingRequestFailure = FailureOf<typeof PairingRequestFailures>;
export interface PairingChannel {
  send(token: string): void;
  close(reason: PairingCloseReason): void;
  isOpen(): boolean;
}
export interface Pairing<R extends string> {
  request(i: {
    deviceId: string;
    label: string;
    codeHash: string;
    rateKey: string;
    channel: PairingChannel;
  }): Promise<Result<{ requestId: string; replaces: Replaces }, PairingRequestFailure>>;
  approve(
    s: ValidSession<R>,
    requestId: string,
    code: string,
    name: string,
  ): Promise<Result<{ deviceId: string; replaces: Replaces }, PairingFailure>>;
  decline(s: ValidSession<R>, requestId: string): Promise<void>;
  pending(
    accountId: string,
  ): Promise<{ requestId: string; label: string; replaces: Replaces; expiresAt: number }[]>;
  dropChannel(requestId: string): Promise<void>;
  ensureConfigured(i: {
    deviceId: string;
    accountId: string;
    name: string;
    token: Secret;
  }): Promise<void>; // deploy-config token as device session
  device(s: ValidSession<R>): Promise<DeviceRow | null>;
  revokeDevice(s: ValidSession<R>, deviceId: string): Promise<boolean>;
  sweep(): PeriodicTask;
  close(): void;
}
const gone = () => err(PairingFailures.make("gone", "pairing unavailable"));
const foreign = () =>
  err(PairingFailures.make("owned_elsewhere", "device belongs to another account"));
/** Throws InvariantError if auth has no sessions.byMethod.device policy (a wiring bug). */
export function createPairing<R extends string>(
  auth: Auth<R>,
  o: {
    stores: PairingStores;
    limiter: RateLimiter;
    clock: Clock;
    random: Random;
    ttlMs?: number;
    maxAttempts?: number;
    maxParked?: number;
    labelMax?: number;
    nameRule?(n: string): string | undefined;
    notify?(p: { requestId: string; label: string }): Promise<void>;
    logger?: Logger;
  },
): Pairing<R> {
  invariant(auth.hasPolicy("device"), "device session policy required");
  const { requests, devices } = o.stores;
  const { maxParked = 100, maxAttempts = 5, labelMax = 80, ttlMs = 300000 } = o;
  invariant(
    [maxParked, maxAttempts, labelMax, ttlMs].every((n) => Number.isSafeInteger(n) && n > 0),
    "invalid pairing limits",
  );
  const channels = new Map<string, PairingChannel>();
  const lane = createKeyedLane();
  let closed = false;
  const now = () => o.clock.now();

  const live = (id: string) => !closed && channels.get(id)?.isOpen();
  function disconnect(id: string, reason: PairingCloseReason) {
    const channel = channels.get(id);
    channels.delete(id);
    channel?.close(reason);
  }
  async function finish(id: string, reason: PairingCloseReason) {
    disconnect(id, reason);
    await requests.settle(id, reason, now());
  }
  const unavailable = (row: PairingRequestRow) =>
    row.outcome !== null || row.expiresAt <= now() || !live(row.requestId);
  const validName = (n: string) =>
    n.trim().length > 0 && n.length <= labelMax && o.nameRule?.(n) === undefined;

  async function status(row: DeviceRow | null): Promise<Replaces> {
    if (
      row?.sessionId &&
      !(await auth.listSessions(row.accountId)).some((s) => s.sessionId === row.sessionId)
    )
      return "revoked";
    return replacement(row);
  }
  async function issue(
    accountId: string,
    deviceId: string,
    name: string,
    input: { requestId: string; expiresAt: number } | { token: Secret },
  ) {
    const configured = "token" in input;
    const old = await devices.get(deviceId);
    if (old && old.accountId !== accountId) return foreign();
    if (configured) {
      const existing = await auth.validateImportedBearer(input.token);
      if (existing.ok) {
        invariant(
          old?.source === "configured" && existing.value.sessionId === old.sessionId,
          "configured credential already in use",
        );
        await devices.rename(accountId, deviceId, name);
        return ok({ deviceId, replaces: replacement(old) });
      }
    }
    const previous = await status(old);
    const {
      session: { sessionId },
      token,
    } = await auth.mintSession(accountId, {
      method: "device",
      carrier: "bearer",
      label: name,
      ...(configured ? { importToken: input.token } : {}),
    });
    let delivered = false;
    try {
      if (!configured && (!live(input.requestId) || input.expiresAt <= now())) return gone();
      // Retire the known predecessor before replacing its durable pointer.
      if (old?.sessionId) await auth.revoke(accountId, old.sessionId);
      const result = await devices.upsert({
        deviceId,
        sessionId,
        accountId,
        name,
        source: configured ? "configured" : "paired",
      });
      if (!result) return foreign();
      if (result.previousSessionId && result.previousSessionId !== old?.sessionId)
        await auth.revoke(accountId, result.previousSessionId);
      if (!configured) {
        const channel = channels.get(input.requestId);
        if (!channel?.isOpen() || input.expiresAt <= now() || closed) return gone();
        try {
          channel.send(token);
        } catch {
          return gone();
        }
        channels.delete(input.requestId);
      }
      delivered = true;
      return ok({
        deviceId,
        replaces:
          result.previousSessionId === (old?.sessionId ?? null) ? previous : result.replaces,
      });
    } finally {
      if (!delivered) {
        await auth.revoke(accountId, sessionId);
        await devices.remove({ accountId, deviceId, sessionId });
        if (!configured) disconnect(input.requestId, "unavailable");
      }
    }
  }
  return {
    async request({ deviceId, label, rateKey, channel, codeHash }) {
      invariant(
        deviceId.length > 0 && deviceId.length <= 256 && codeDigest.safeParse(codeHash).success,
        "invalid pairing request",
      );
      const ticket = await o.limiter.take([
        { name: "pairing", key: rateKey, limit: 10, windowMs: 60000 },
      ]);
      if (!ticket.ok) {
        channel.close("capacity");
        return err(
          PairingRequestFailures.make("rate_limited", "pairing rate exceeded", {
            retryAfterMs: ticket.error.retryAfterMs,
          }),
        );
      }
      if (closed || channels.size >= maxParked || !channel.isOpen()) {
        channel.close(closed ? "unavailable" : "capacity");
        return err(PairingRequestFailures.make("capacity", "pairing unavailable"));
      }
      const requestId = randomToken(o.random);
      label = label.slice(0, labelMax);
      channels.set(requestId, channel);
      try {
        await requests.create({ deviceId, label, codeHash, requestId, expiresAt: now() + ttlMs });
        const replaces = await status(await devices.get(deviceId));
        if (!live(requestId)) {
          await finish(requestId, "unavailable");
          return err(PairingRequestFailures.make("capacity", "pairing unavailable"));
        }
        try {
          await o.notify?.({ requestId, label });
        } catch {
          o.logger?.warn("pairing.notify_failed");
        }
        return ok({ requestId, replaces });
      } catch (error) {
        disconnect(requestId, "unavailable");
        throw error;
      }
    },
    async approve({ accountId }, id, code, name) {
      const row = await requests.find(id);
      if (!row) return err(PairingFailures.make("not_found", "unknown request"));
      return lane.run(row.deviceId, async () => {
        const current = await requests.find(id);
        if (!current || unavailable(current)) {
          await finish(id, row.expiresAt <= now() ? "expired" : "unavailable");
          return gone();
        }
        const device = await devices.get(row.deviceId);
        if (device && device.accountId !== accountId) return foreign();
        if (!validName(name))
          return err(PairingFailures.make("invalid_name", "invalid device name"));
        const attempt = await requests.spendAttempt(id);
        if (!attempt || attempt > maxAttempts) {
          await finish(id, "declined");
          return gone();
        }
        if (!normalizePairingCode(code) || (await hashPairingCode(code)) !== row.codeHash) {
          if (attempt === maxAttempts) await finish(id, "declined");
          return err(PairingFailures.make("invalid_code", "code mismatch"));
        }
        if (!(await requests.settle(id, "approved", now()))) return gone();
        try {
          return await issue(accountId, row.deviceId, name, row);
        } finally {
          disconnect(id, "unavailable");
        }
      });
    },
    async decline({ accountId }, id) {
      const row = await requests.find(id);
      if (!row) return;
      const owner = await devices.get(row.deviceId);
      if (!owner || owner.accountId === accountId) await finish(id, "declined");
    },
    async pending(accountId) {
      const result = [];
      for (const { requestId, label, deviceId, expiresAt } of await requests.pending()) {
        if (expiresAt <= now()) continue;
        const owner = await devices.get(deviceId);
        if (!owner || owner.accountId === accountId)
          result.push({ requestId, label, expiresAt, replaces: await status(owner) });
      }
      return result;
    },
    dropChannel: (id) => finish(id, "unavailable"),
    async ensureConfigured({ accountId, deviceId, name, token }) {
      invariant(validName(name), "invalid device name");
      const result = await lane.run(deviceId, () => issue(accountId, deviceId, name, { token }));
      invariant(result.ok, "configured device unavailable");
    },
    async device(s) {
      const device = await devices.bySession(s.sessionId);
      return device?.accountId === s.accountId ? device : null;
    },
    revokeDevice({ accountId }, deviceId) {
      return lane.run(deviceId, async () => {
        const row = await devices.get(deviceId);
        if (!row?.sessionId || row.accountId !== accountId) return false;
        await auth.revoke(accountId, row.sessionId);
        return !!(await devices.remove({ deviceId, accountId, sessionId: row.sessionId }));
      });
    },
    sweep: () => ({
      name: "pairing",
      intervalMs: Math.min(ttlMs, 60000),
      async run() {
        await requests.prune(now());
        for (const id of await requests.stale(now())) await finish(id, "expired");
      },
    }),
    close() {
      closed = true;
      for (const id of channels.keys()) disconnect(id, "unavailable");
    },
  };
}
