// push/testing/push-job-store (neutral): an in-memory PushJobStore on an injected clock.

import type { Clock } from "@keel-kit/base";
import { InvariantError } from "@keel-kit/result/invariant";
import type { PushJob, PushJobStore } from "../durable.ts";
import type { PushPayload } from "../payload.ts";
import type { SendOptions } from "../send.ts";

/** A job as the app enqueues it. */
export interface NewPushJob {
  id: string;
  owner: string;
  payload: PushPayload;
  send?: SendOptions;
  createdAt: number;
}

export interface MemoryPushJobStore extends PushJobStore {
  /** Enqueues a job, due at once. An id added twice is a bug. */
  add(job: NewPushJob): Promise<void>;
}

interface Row {
  readonly job: NewPushJob;
  attempt: number;
  dueAt: number;
  leaseUntil: number | undefined;
  done: boolean;
}

export function memoryPushJobStore(o: { clock: Pick<Clock, "now"> }): MemoryPushJobStore {
  const rows = new Map<string, Row>();
  return {
    add(job) {
      if (rows.has(job.id)) throw new InvariantError(`memoryPushJobStore: job ${job.id} exists`);
      rows.set(job.id, {
        job: { ...job },
        attempt: 0,
        dueAt: job.createdAt,
        leaseUntil: undefined,
        done: false,
      });
      return Promise.resolve();
    },
    claim(id, leaseS) {
      const row = rows.get(id);
      const now = o.clock.now();
      if (row === undefined) return Promise.resolve("unknown");
      if (row.done || now < row.dueAt) return Promise.resolve(null);
      if (row.leaseUntil !== undefined && now < row.leaseUntil) return Promise.resolve(null);
      row.attempt += 1;
      row.leaseUntil = now + leaseS * 1000;
      const claimed: PushJob = { ...row.job, attempt: row.attempt };
      return Promise.resolve(claimed);
    },
    sent(id, attempt) {
      const row = rows.get(id);
      if (row === undefined || row.attempt !== attempt) return Promise.resolve(false);
      row.done = true;
      return Promise.resolve(true);
    },
    failed(id, attempt, nextAt) {
      const row = rows.get(id);
      // Only the latest claim may end its own lease; a finished job stays finished.
      if (row === undefined || row.attempt !== attempt || row.done) return Promise.resolve(false);
      if (nextAt === null) row.done = true;
      else row.dueAt = nextAt;
      row.leaseUntil = undefined;
      return Promise.resolve(true);
    },
  };
}
