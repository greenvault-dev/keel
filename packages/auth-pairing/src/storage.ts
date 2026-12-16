import { type RecordQuery, type Records, recordDdl, recordFactory } from "@keel-kit/auth";
import { invariant } from "@keel-kit/result";
import { z } from "zod";
export const REPLACES = ["active", "revoked"] as const;
export type Replaces = (typeof REPLACES)[number] | null;
export const DEVICE_SOURCES = ["paired", "configured"] as const;
const text = z.string();
export const codeDigest: z.ZodType<string> = text.regex(/^[a-f0-9]{64}$/);
const request: z.ZodType<PairingRequestRow> = z.object({
  requestId: text,
  deviceId: text,
  label: text,
  codeHash: codeDigest,
  expiresAt: z.number(),
  attempts: z.int().nonnegative(),
  outcome: text.nullable(),
  settledAt: z.number().nullable(),
});
const device: z.ZodType<DeviceRow> = z.object({
  accountId: text,
  deviceId: text,
  sessionId: text.nullable(),
  name: text,
  source: z.enum(DEVICE_SOURCES),
});
export interface PairingRequestRow {
  requestId: string;
  deviceId: string;
  label: string;
  codeHash: string;
  expiresAt: number;
  attempts: number;
  outcome: string | null;
  settledAt: number | null;
}
export type NewPairingRequest = Omit<PairingRequestRow, "attempts" | "outcome" | "settledAt">;
export interface DeviceRow {
  accountId: string;
  deviceId: string;
  sessionId: string | null;
  name: string;
  source: (typeof DEVICE_SOURCES)[number];
}
export type DeviceUpsert = DeviceRow & { sessionId: string };
export interface PairingStores {
  requests: {
    create(r: NewPairingRequest): Promise<void>;
    find(id: string): Promise<PairingRequestRow | null>;
    spendAttempt(id: string): Promise<number>;
    settle(id: string, outcome: string, at: number): Promise<boolean>;
    stale(before: number): Promise<string[]>;
    pending(): Promise<PairingRequestRow[]>;
    prune(before: number): Promise<void>;
  };
  devices: {
    get(id: string): Promise<DeviceRow | null>;
    upsert(
      d: DeviceUpsert,
    ): Promise<{ replaces: Replaces; previousSessionId: string | null } | null>;
    bySession(sessionId: string): Promise<DeviceRow | null>;
    list(accountId: string): Promise<DeviceRow[]>;
    rename(accountId: string, deviceId: string, name: string): Promise<boolean>;
    remove(i: { deviceId: string; accountId: string; sessionId?: string }): Promise<string | null>;
  };
}
export function replacement(d: DeviceRow | null): Replaces {
  return d ? (d.sessionId === null ? "revoked" : "active") : null;
}
const next = (revision?: string) => String(Number(revision ?? 0) + 1);
export function stores(r: Records<PairingRequestRow>, d: Records<DeviceRow>): PairingStores {
  async function change(id: string, update: (value: PairingRequestRow) => PairingRequestRow) {
    for (;;) {
      const row = await r.get(id);
      if (!row || row.value.outcome !== null) return null;
      const value = update(row.value);
      if (await r.put({ ...row, revision: next(row.revision), value }, row.revision)) return value;
    }
  }
  const pending = async () =>
    (await r.list()).map((row) => row.value).filter((v) => v.outcome === null);
  return {
    requests: {
      async create(input) {
        const value = request.parse({ ...input, attempts: 0, outcome: null, settledAt: null });
        invariant(
          await r.put({
            id: value.requestId,
            lookup: value.requestId,
            owner: value.deviceId,
            value,
            revision: next(),
          }),
          "duplicate pairing request",
        );
      },
      async find(id) {
        return (await r.get(id))?.value ?? null;
      },
      async spendAttempt(id) {
        return (await change(id, (v) => ({ ...v, attempts: v.attempts + 1 })))?.attempts ?? 0;
      },
      async settle(id, outcome, settledAt) {
        return !!(await change(id, (v) => ({ ...v, outcome, settledAt })));
      },
      async stale(before) {
        return (await pending()).filter((v) => v.expiresAt <= before).map((v) => v.requestId);
      },
      pending,
      async prune(before) {
        for (const row of await r.list())
          if (row.value.outcome !== null && row.value.expiresAt <= before)
            await r.remove(row.id, row.revision);
      },
    },
    devices: {
      async get(id) {
        return (await d.get(id))?.value ?? null;
      },
      async upsert(input) {
        const value = device.parse(input),
          id = value.deviceId;
        for (;;) {
          const row = await d.get(id);
          if (row && row.owner !== value.accountId) return null;
          if (
            await d.put(
              { id, lookup: id, owner: value.accountId, revision: next(row?.revision), value },
              row?.revision,
            )
          )
            return {
              replaces: replacement(row?.value ?? null),
              previousSessionId: row?.value.sessionId ?? null,
            };
        }
      },
      async bySession(id) {
        return (await d.list()).find((row) => row.value.sessionId === id)?.value ?? null;
      },
      async list(owner) {
        return (await d.list(owner)).map((row) => row.value);
      },
      async rename(owner, id, name) {
        const row = await d.get(id);
        return (
          !!row &&
          row.owner === owner &&
          d.put(
            { ...row, revision: next(row.revision), value: { ...row.value, name } },
            row.revision,
          )
        );
      },
      async remove({ deviceId, accountId, sessionId }) {
        for (;;) {
          const row = await d.get(deviceId);
          if (
            !row ||
            row.owner !== accountId ||
            !row.value.sessionId ||
            (sessionId !== undefined && row.value.sessionId !== sessionId)
          )
            return null;
          if (
            await d.put(
              { ...row, revision: next(row.revision), value: { ...row.value, sessionId: null } },
              row.revision,
            )
          )
            return row.value.sessionId;
        }
      },
    },
  };
}
const requests = "pairing_requests",
  devices = "pairing_devices";
export function ddl(prefix: string): string {
  return recordDdl(prefix, [requests, devices]);
}
export function sqlStores(prefix: string, q: RecordQuery): PairingStores {
  const records = recordFactory(prefix, q);
  return stores(records(requests, request), records(devices, device));
}
