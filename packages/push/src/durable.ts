// push/durable (neutral): the delivery step of a persisted push job. The app's job system schedules
// deliver(id); this package has no scheduler, sweep or repository of its own.

import {
  type BackoffPolicy,
  backoffDelay,
  type Clock,
  checkBackoffPolicy,
  type Random,
} from "@keel-kit/base";
import { type Logger, noopLogger } from "@keel-kit/log";
import {
  defineFailures,
  err,
  type FailureOf,
  type Failures,
  ok,
  type Result,
} from "@keel-kit/result";
import { InvariantError, isInvariantError } from "@keel-kit/result/invariant";
import { z } from "zod";
import type { Notifier, NotifyOutcome } from "./notifier.ts";
import type { PushPayload } from "./payload.ts";
import type { SendOptions } from "./send.ts";

/** A persisted push, as a claim returns it. */
export interface PushJob {
  id: string;
  owner: string;
  payload: PushPayload;
  /**
   * The transport options the push was enqueued with. Its ttlS is capped by what is left of maxAgeMs, so a
   * late attempt never asks the push service to keep the push beyond the job's age limit.
   */
  send?: SendOptions;
  /** When the job was created, epoch ms. */
  createdAt: number;
  /** The number of claims so far, this one included: 1 on the first. It is also the claim's token. */
  attempt: number;
}

/**
 * Where push jobs persist. A store gives a job to exactly one of any number of concurrent claims. sent and
 * failed carry the attempt of the claim that ends: when a later claim holds the job (the first one's lease
 * ran out), they change nothing and answer false, so a stale worker never finishes, revives or releases a
 * job it lost, and learns that it lost it.
 *
 * Which jobs are due is the app's own query over its table, not part of this seam: a job is due when it is
 * not finished, its due time (createdAt, then each nextAt) has come, and no lease holds it.
 */
export interface PushJobStore {
  /**
   * Claims a due job for leaseS seconds. "unknown" when no job has this id; null when it is finished, not
   * yet due, or held by another claim whose lease has not ended. Every successful claim counts an attempt.
   */
  claim(id: string, leaseS: number): Promise<PushJob | "unknown" | null>;
  /** Finishes the job when `attempt` is still its latest claim; false (nothing changed) otherwise. */
  sent(id: string, attempt: number): Promise<boolean>;
  /**
   * When `attempt` is still its latest claim and the job is not finished: releases it, due again at nextAt
   * (epoch ms), or finishes it for good when null, and answers true. Otherwise changes nothing and answers
   * false.
   */
  failed(id: string, attempt: number, nextAt: number | null): Promise<boolean>;
}

/** Why durable delivery gave a job up. refused: every device that failed refused the push for good. */
export const DROP_REASONS = ["max_age", "max_attempts", "refused"] as const;
export type DropReason = (typeof DROP_REASONS)[number];

export const DurableFailures: Failures<{
  retry: { nextAt: number };
  dropped: { reason: DropReason };
  unknown_job: {};
}> = defineFailures({
  retry: z.object({ nextAt: z.number() }),
  dropped: z.object({ reason: z.enum(DROP_REASONS) }),
  unknown_job: z.object({}),
});
export type DurableFailure = FailureOf<typeof DurableFailures>;

/** 30 s, then doubling to 5 min, with equal jitter; four deliveries in all. */
export const DEFAULT_PUSH_BACKOFF: BackoffPolicy = Object.freeze({
  baseMs: 30_000,
  maxMs: 300_000,
  factor: 2,
  jitter: "equal",
  maxAttempts: 4,
});
/**
 * The claim lease, seconds: well above the send timeout. A lease must outlast one notifier send: the
 * subscription and presence lookups plus one transport deadline (sends run in parallel).
 */
export const DEFAULT_LEASE_S = 60;
/** A push older than this is dropped, not sent late. */
export const DEFAULT_MAX_AGE_MS: number = 24 * 60 * 60 * 1000;

export interface DurableDeliveryOptions {
  jobs: PushJobStore;
  notifier: Notifier;
  clock: Clock;
  random: Random;
  backoff?: BackoffPolicy;
  leaseS?: number;
  maxAgeMs?: number;
  logger?: Logger;
}

/** How a delivery that is not a failure ended; see DurableDelivery.deliver. */
export const DELIVER_OUTCOMES = ["sent", "no_devices", "skipped", "duplicate"] as const;
export type DeliverOutcome = (typeof DELIVER_OUTCOMES)[number];

export interface DurableDelivery {
  /**
   * Delivers one job. unknown_job: no job has this id (a typo, or a job deleted since). duplicate: another
   * claim holds it or it is done, also when this claim's lease ran out during the send and a later claim
   * took the job (nothing this worker decided was persisted). skipped: the owner had a visible tab. sent: at
   * least one device took it. no_devices: the owner had no subscription left to take it (none, or every one
   * gone), so nobody received it and there is nothing to retry. Each of these finishes the job. When every
   * failure was permanent (a refusal such as 400, 403 or 413, or a refused certificate) it is dropped
   * (refused) at once. Otherwise, also when the subscription store failed, it is retried per the policy
   * (retry, with the persisted nextAt, never sooner than a push service's Retry-After) until the policy is
   * spent (dropped max_attempts); a job older than maxAgeMs is dropped (max_age) without a send.
   */
  deliver(id: string): Promise<Result<DeliverOutcome, DurableFailure>>;
}

export function createDurableDelivery(o: DurableDeliveryOptions): DurableDelivery {
  const backoff = o.backoff ?? DEFAULT_PUSH_BACKOFF;
  const leaseS = o.leaseS ?? DEFAULT_LEASE_S;
  const maxAgeMs = o.maxAgeMs ?? DEFAULT_MAX_AGE_MS;
  checkBackoffPolicy(backoff);
  if (!Number.isFinite(leaseS) || leaseS <= 0)
    throw new InvariantError("createDurableDelivery: leaseS must be positive and finite");
  if (!(maxAgeMs > 0)) throw new InvariantError("createDurableDelivery: maxAgeMs must be positive");
  const { jobs, notifier, clock, random } = o;
  const logger = o.logger ?? noopLogger;

  return {
    async deliver(id) {
      const job = await jobs.claim(id, leaseS);
      if (job === "unknown") {
        logger.warn("push.job_unknown", { job: id });
        return err(DurableFailures.make("unknown_job", `no push job has the id ${id}`));
      }
      if (job === null) return ok("duplicate");
      const { attempt } = job;
      const fields = { job: id, owner: job.owner, attempt };
      // A false answer: a later claim holds the job, so this worker's outcome was not persisted.
      const lost = (): Result<"duplicate", never> => {
        logger.info("push.job_lease_lost", fields);
        return ok("duplicate");
      };
      const drop = async (reason: DropReason, message: string) => {
        if (!(await jobs.failed(id, attempt, null))) return lost();
        logger.warn("push.job_dropped", { ...fields, reason });
        return err(DurableFailures.make("dropped", message, { reason }));
      };
      const leftMs = job.createdAt + maxAgeMs - clock.now();
      if (leftMs < 0) return drop("max_age", "the push is too old");
      let outcome: NotifyOutcome | undefined;
      try {
        outcome = await notifier.send(job.owner, job.payload, sendOptions(job, leftMs));
      } catch (e) {
        if (isInvariantError(e)) throw e;
        logger.warn("push.job_send_threw", { ...fields, err: e });
      }
      const finish = async (how: "sent" | "no_devices" | "skipped") => {
        if (!(await jobs.sent(id, attempt))) return lost();
        if (how === "no_devices") logger.info("push.job_no_devices", fields);
        return ok(how);
      };
      if (outcome !== undefined && !outcome.storeFailed) {
        if (outcome.skipped) return finish("skipped");
        if (outcome.delivered > 0) return finish("sent");
        if (outcome.failed === 0) return finish("no_devices");
        if (outcome.retryable === 0)
          return drop("refused", "every device refused the push for good");
      }
      const delay = backoffDelay(backoff, attempt, random);
      if (delay === null) return drop("max_attempts", "the push failed on every attempt");
      // A push service's Retry-After is a floor: never sooner than it asked.
      const nextAt = clock.now() + Math.max(delay, outcome?.retryAfterMs ?? 0);
      if (!(await jobs.failed(id, attempt, nextAt))) return lost();
      logger.info("push.job_retry", { ...fields, nextAt });
      return err(DurableFailures.make("retry", "the push will be retried", { nextAt }));
    },
  };
}

/** The job's own options, its ttlS capped by the whole seconds left before maxAgeMs. */
function sendOptions(job: PushJob, leftMs: number): SendOptions {
  const leftS = Math.floor(leftMs / 1000);
  const ttlS = job.send?.ttlS;
  return { ...job.send, ttlS: ttlS === undefined ? leftS : Math.min(ttlS, leftS) };
}
