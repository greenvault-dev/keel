// push/testing (neutral): the contracts of push's five seams and their describe functions. Every
// implementation, real or fake, passes the same named cases.

import {
  type Contract,
  type ContractCase,
  defineContract,
  type RunOptions,
  runContract,
  type TestApi,
} from "@keel-kit/contract-kit";
import { isInvariantError } from "@keel-kit/result/invariant";
import type { PushJob, PushJobStore } from "./durable.ts";
import type { KeyFileSeam } from "./key-file.ts";
import { PUSH_PAYLOAD_MAX_BYTES, type PushPayload, payloadBytes } from "./payload.ts";
import type { Presence } from "./presence.ts";
import {
  isRetryable,
  type PushTransport,
  type SendOptions,
  type SendResult,
  type SubscriptionStore,
  type Urgency,
} from "./send.ts";
import type { PushSubscriptionInput } from "./subscription.ts";
import type { NewPushJob } from "./testing/push-job-store.ts";
import type { ScriptedAnswer } from "./testing/push-transport.ts";

export type { NewPushJob } from "./testing/push-job-store.ts";
export type { ScriptedAnswer } from "./testing/push-transport.ts";

type Make<S> = () => S | Promise<S>;

// A real point on P-256 (public material; its private key was never kept) and 16 random auth bytes, so a
// transport that encrypts before its HTTP layer can run the contract too.
const P256DH =
  "BC7Z3c5l8fTZizbUb6y3x0X59yHo8jRXNh-U5usg5Jd-wdXEkCyCBlZjuUWEZeik-lYS3LncbVyT3j60CJN6l6Q";
const AUTH = "2-AMOIT8zMoXDo-Cj65jGA";

/** A subscription that passes parseSubscription: endpoint number `i` on a default push service. */
export function exampleSubscription(i = 0): PushSubscriptionInput {
  return {
    endpoint: `https://fcm.googleapis.com/fcm/send/canary-${i}`,
    p256dh: P256DH,
    auth: AUTH,
  };
}

/** A payload that passes pushPayloadSchema with no actions. */
export function examplePayload(kind = "note"): PushPayload {
  return { kind, title: "Title", body: "Body", url: "/inbox" };
}

/** examplePayload with its body filled with `char` until the payload is `bytes` UTF-8 JSON bytes, or just over. */
export function sizedPayload(bytes: number, char = "x"): PushPayload {
  const p = { ...examplePayload(), body: "" };
  const per = new TextEncoder().encode(char).length;
  p.body = char.repeat(Math.max(0, Math.ceil((bytes - payloadBytes(p)) / per)));
  return p;
}

// ---- subscription-store --------------------------------------------------------------------------------

const listed = (deviceId: string, i: number): unknown => ({
  deviceId,
  subscription: exampleSubscription(i),
});

export const subscriptionStoreContract: Contract<SubscriptionStore> = defineContract(
  "subscription-store",
  [
    {
      name: "an owner without subscriptions lists none",
      async run(store, ctx) {
        ctx.equal(await store.list("owner-a"), []);
      },
    },
    {
      name: "upsert then list returns the subscription under its device",
      async run(store, ctx) {
        await store.upsert("owner-a", "dev-1", exampleSubscription(1));
        ctx.equal(await store.list("owner-a"), [listed("dev-1", 1)]);
      },
    },
    {
      name: "upsert of the same device replaces its subscription",
      async run(store, ctx) {
        await store.upsert("owner-a", "dev-1", exampleSubscription(1));
        await store.upsert("owner-a", "dev-1", exampleSubscription(2));
        ctx.equal(await store.list("owner-a"), [listed("dev-1", 2)]);
      },
    },
    {
      name: "owners are isolated",
      async run(store, ctx) {
        await store.upsert("owner-a", "dev-1", exampleSubscription(1));
        await store.upsert("owner-b", "dev-1", exampleSubscription(2));
        ctx.equal(await store.list("owner-b"), [listed("dev-1", 2)]);
        await store.remove("owner-b", "dev-1");
        ctx.equal(await store.list("owner-a"), [listed("dev-1", 1)], "the other owner keeps it");
      },
    },
    {
      name: "remove deletes one device, and removing an unknown one is no error",
      async run(store, ctx) {
        await store.upsert("owner-a", "dev-1", exampleSubscription(1));
        await store.upsert("owner-a", "dev-2", exampleSubscription(2));
        await store.remove("owner-a", "dev-1");
        await store.remove("owner-a", "dev-9");
        ctx.equal(await store.list("owner-a"), [listed("dev-2", 2)]);
      },
    },
    {
      name: "noteResult takes every outcome and ignores an unknown device",
      async run(store, ctx) {
        const retry: SendResult = {
          ok: false,
          error: { kind: "rejected", message: "answered 429", status: 429, retryable: true },
        };
        await store.upsert("owner-a", "dev-1", exampleSubscription(1));
        await store.noteResult("owner-a", "dev-1", { ok: true, value: "sent" }, 1_000);
        await store.noteResult("owner-a", "dev-1", retry, 2_000);
        await store.noteResult("owner-a", "dev-9", { ok: true, value: "gone" }, 3_000);
        ctx.equal(
          await store.list("owner-a"),
          [listed("dev-1", 1)],
          "noting changes nothing listed",
        );
      },
    },
  ],
);

export const describeSubscriptionStoreConformance = (
  make: Make<SubscriptionStore>,
  api: TestApi,
  o?: RunOptions,
): void => runContract(subscriptionStoreContract, make, api, o);

// ---- presence ------------------------------------------------------------------------------------------

/** A Presence on a clock the contract moves, with the window it was built with. */
export interface PresenceSubject {
  presence: Presence;
  windowMs: number;
  advance(ms: number): Promise<void>;
}

export const presenceContract: Contract<PresenceSubject> = defineContract("presence", [
  {
    name: "an owner never heard from is not visible",
    async run({ presence }, ctx) {
      ctx.equal(await presence.visible("owner-a"), false);
    },
  },
  {
    name: "a visible report makes the owner visible",
    async run({ presence }, ctx) {
      await presence.report("owner-a", "tab-1", true);
      ctx.equal(await presence.visible("owner-a"), true);
    },
  },
  {
    name: "a hidden report of the only visible tab ends visibility",
    async run({ presence }, ctx) {
      await presence.report("owner-a", "tab-1", true);
      await presence.report("owner-a", "tab-1", false);
      ctx.equal(await presence.visible("owner-a"), false);
    },
  },
  {
    name: "one visible tab keeps the owner visible while another hides",
    async run({ presence }, ctx) {
      await presence.report("owner-a", "tab-1", true);
      await presence.report("owner-a", "tab-2", true);
      await presence.report("owner-a", "tab-2", false);
      ctx.equal(await presence.visible("owner-a"), true);
    },
  },
  {
    name: "a visible report expires after the window and a fresh one renews it",
    async run(s, ctx) {
      const { presence, windowMs } = s;
      await presence.report("owner-a", "tab-1", true);
      await s.advance(windowMs - 1);
      ctx.equal(await presence.visible("owner-a"), true, "inside the window");
      await presence.report("owner-a", "tab-1", true);
      await s.advance(windowMs - 1);
      ctx.equal(await presence.visible("owner-a"), true, "renewed");
      await s.advance(1);
      ctx.equal(await presence.visible("owner-a"), false, "expired");
    },
  },
  {
    name: "owners are isolated",
    async run({ presence }, ctx) {
      await presence.report("owner-a", "tab-1", true);
      ctx.equal(await presence.visible("owner-b"), false);
    },
  },
]);

export const describePresenceConformance = (
  make: Make<PresenceSubject>,
  api: TestApi,
  o?: RunOptions,
): void => runContract(presenceContract, make, api, o);

// ---- push-transport ------------------------------------------------------------------------------------

/**
 * A PushTransport whose push service answers as told. `answer` scripts the next send; `sends` counts the
 * sends that reached the wire, so a refusal can be shown to send nothing.
 */
export interface PushTransportSubject {
  transport: PushTransport;
  answer(a: ScriptedAnswer): void;
  sends(): number;
}

const sent = (value: "sent" | "gone"): unknown => ({ ok: true, value });
const rejected = (status: number, retryable: boolean, retryAfterMs?: number): unknown => ({
  ok: false,
  kind: "rejected",
  status,
  retryable,
  ...(retryAfterMs === undefined ? {} : { retryAfterMs }),
});

const STATUS_TABLE: readonly { status: number; outcome: unknown }[] = [
  { status: 201, outcome: sent("sent") },
  { status: 202, outcome: sent("sent") },
  { status: 404, outcome: sent("gone") },
  { status: 410, outcome: sent("gone") },
  { status: 408, outcome: rejected(408, true) },
  { status: 429, outcome: rejected(429, true) },
  { status: 500, outcome: rejected(500, true) },
  { status: 503, outcome: rejected(503, true) },
  { status: 400, outcome: rejected(400, false) },
  { status: 403, outcome: rejected(403, false) },
  { status: 413, outcome: rejected(413, false) },
];

const REFUSED_ENDPOINTS: readonly string[] = [
  "http://fcm.googleapis.com/fcm/send/canary",
  "http://localhost:8080/send/canary",
  "https://fcm.googleapis.com:8443/fcm/send/canary",
  "https://203.0.113.7/send/canary",
  "https://[2001:db8::1]/send/canary",
  "https://push.example.com/send/canary",
  "https://fcm.googleapis.com.example.com/send/canary",
];

// Cast: a caller without types can pass any of these.
const MALFORMED_OPTIONS: readonly SendOptions[] = [
  { ttlS: -1 },
  { ttlS: 1.5 },
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the malformed value under test
  { urgency: "urgent" as Urgency },
  { topic: "has space" },
  { topic: "a".repeat(33) },
];

// Payloads the PushPayload type admits but a worker's pushPayloadSchema refuses: the device would show nothing.
const INVALID_PAYLOADS: readonly { label: string; change: Partial<PushPayload> }[] = [
  { label: "renotify without a tag", change: { renotify: true } },
  { label: "a protocol-relative url", change: { url: "//evil.example.com/x" } },
  { label: "a backslash url", change: { url: "/\\evil.example.com" } },
  { label: "an empty kind", change: { kind: "" } },
  { label: "an empty tag", change: { tag: "" } },
  { label: "an action without a title", change: { actions: [{ action: "open", title: " " }] } },
];

/** The outcome without the message and cause, which differ between implementations. */
function shapeOf(r: SendResult): unknown {
  if (r.ok) return { ok: true, value: r.value };
  const e = r.error;
  return e.kind === "rejected"
    ? rejected(e.status, e.retryable, e.retryAfterMs)
    : { ok: false, kind: e.kind, retryable: isRetryable(e) };
}

const sendExample = (s: PushTransportSubject): Promise<SendResult> =>
  s.transport.send(exampleSubscription(), examplePayload());

const transportCases: ContractCase<PushTransportSubject>[] = [
  ...STATUS_TABLE.map(
    (row): ContractCase<PushTransportSubject> => ({
      name: `an answer of ${row.status} is classified`,
      async run(s, ctx) {
        s.answer(row.status);
        ctx.equal(shapeOf(await sendExample(s)), row.outcome);
        ctx.equal(s.sends(), 1, "one send");
      },
    }),
  ),
  {
    name: "a socket failure is network",
    async run(s, ctx) {
      s.answer("network");
      ctx.equal(shapeOf(await sendExample(s)), { ok: false, kind: "network", retryable: true });
    },
  },
  {
    name: "a refused TLS certificate is certificate, not retryable, with the error code",
    async run(s, ctx) {
      s.answer("certificate");
      const r = await sendExample(s);
      ctx.equal(shapeOf(r), { ok: false, kind: "certificate", retryable: false });
      ctx.equal(
        !r.ok && r.error.kind === "certificate" ? r.error.code : undefined,
        "DEPTH_ZERO_SELF_SIGNED_CERT",
      );
    },
  },
  {
    name: "no answer in time is timeout",
    async run(s, ctx) {
      s.answer("timeout");
      ctx.equal(shapeOf(await sendExample(s)), { ok: false, kind: "timeout", retryable: true });
    },
  },
  {
    name: "a retryable answer carries the push service's Retry-After in ms",
    async run(s, ctx) {
      s.answer({ status: 429, retryAfter: "30" });
      ctx.equal(shapeOf(await sendExample(s)), rejected(429, true, 30_000));
      s.answer({ status: 503, retryAfter: "soon" });
      ctx.equal(
        shapeOf(await sendExample(s)),
        rejected(503, true),
        "a malformed header is ignored",
      );
    },
  },
  ...REFUSED_ENDPOINTS.map(
    (endpoint): ContractCase<PushTransportSubject> => ({
      name: `a stored endpoint outside the known push services is gone, unsent: ${endpoint}`,
      async run(s, ctx) {
        const r = await s.transport.send({ ...exampleSubscription(), endpoint }, examplePayload());
        ctx.equal(shapeOf(r), sent("gone"));
        ctx.equal(s.sends(), 0, "nothing sent");
      },
    }),
  ),
  {
    name: "a stored subscription with malformed keys is gone, unsent",
    async run(s, ctx) {
      const to = { ...exampleSubscription(), auth: "c2hvcnQ" };
      ctx.equal(shapeOf(await s.transport.send(to, examplePayload())), sent("gone"));
      ctx.equal(s.sends(), 0, "nothing sent");
    },
  },
  {
    name: "a payload of exactly PUSH_PAYLOAD_MAX_BYTES is sent",
    async run(s, ctx) {
      const p = sizedPayload(PUSH_PAYLOAD_MAX_BYTES);
      ctx.equal(payloadBytes(p), PUSH_PAYLOAD_MAX_BYTES, "the fixture's size");
      ctx.equal(shapeOf(await s.transport.send(exampleSubscription(), p)), sent("sent"));
      ctx.equal(s.sends(), 1, "one send");
    },
  },
  ...[
    { label: "one byte over", p: () => sizedPayload(PUSH_PAYLOAD_MAX_BYTES + 1) },
    // Under the cap in UTF-16 units, over it in UTF-8 bytes.
    { label: "over in UTF-8 bytes only", p: () => sizedPayload(PUSH_PAYLOAD_MAX_BYTES + 2, "é") },
  ].map(
    (row): ContractCase<PushTransportSubject> => ({
      name: `a payload ${row.label} is refused 413, unsent`,
      async run(s, ctx) {
        const p = row.p();
        ctx.equal(payloadBytes(p) > PUSH_PAYLOAD_MAX_BYTES, true, "the fixture is over");
        ctx.equal(JSON.stringify(p).length <= PUSH_PAYLOAD_MAX_BYTES + 1, true, "few UTF-16 units");
        ctx.equal(shapeOf(await s.transport.send(exampleSubscription(), p)), rejected(413, false));
        ctx.equal(s.sends(), 0, "nothing sent");
      },
    }),
  ),
  ...INVALID_PAYLOADS.map(
    (row): ContractCase<PushTransportSubject> => ({
      name: `a payload the worker's schema refuses is refused 400, unsent: ${row.label}`,
      async run(s, ctx) {
        const p: PushPayload = { ...examplePayload(), ...row.change };
        ctx.equal(shapeOf(await s.transport.send(exampleSubscription(), p)), rejected(400, false));
        ctx.equal(s.sends(), 0, "nothing sent");
      },
    }),
  ),
  ...MALFORMED_OPTIONS.map(
    (o): ContractCase<PushTransportSubject> => ({
      name: `a malformed option is a bug that throws, unsent: ${JSON.stringify(o)}`,
      async run(s, ctx) {
        let thrown: unknown;
        try {
          await s.transport.send(exampleSubscription(), examplePayload(), o);
        } catch (e) {
          thrown = e;
        }
        ctx.equal(isInvariantError(thrown), true, "an InvariantError");
        ctx.equal(s.sends(), 0, "nothing sent");
      },
    }),
  ),
];

export const pushTransportContract: Contract<PushTransportSubject> = defineContract(
  "push-transport",
  transportCases,
);

export const describePushTransportConformance = (
  make: Make<PushTransportSubject>,
  api: TestApi,
  o?: RunOptions,
): void => runContract(pushTransportContract, make, api, o);

// ---- push-job-store ------------------------------------------------------------------------------------

/** A PushJobStore with a way to enqueue and a clock the contract moves. */
export interface PushJobStoreSubject {
  jobs: PushJobStore;
  add(job: NewPushJob): Promise<void>;
  /** The store's current time, epoch ms. */
  now(): number;
  advance(ms: number): Promise<void>;
}

const LEASE_S = 60;

/** The attempt of a successful claim, or undefined for "unknown" and null. */
const attemptOf = (c: PushJob | "unknown" | null): number | undefined =>
  typeof c === "object" && c !== null ? c.attempt : undefined;

const jobOf = (s: PushJobStoreSubject, id = "job-1"): NewPushJob => ({
  id,
  owner: "owner-a",
  payload: examplePayload(),
  createdAt: s.now(),
});

export const pushJobStoreContract: Contract<PushJobStoreSubject> = defineContract(
  "push-job-store",
  [
    {
      name: "an unknown job cannot be claimed, and its claim says so",
      async run(s, ctx) {
        ctx.equal(await s.jobs.claim("job-9", LEASE_S), "unknown");
        await s.add(jobOf(s));
        ctx.equal(await s.jobs.claim("job-9", LEASE_S), "unknown", "beside a known job");
        ctx.equal(await s.jobs.sent("job-9", 1), false, "sent");
        ctx.equal(await s.jobs.failed("job-9", 1, null), false, "failed");
      },
    },
    {
      name: "the first claim returns the job as added, attempt 1",
      async run(s, ctx) {
        const job = jobOf(s);
        await s.add(job);
        ctx.equal(await s.jobs.claim(job.id, LEASE_S), { ...job, attempt: 1 });
      },
    },
    {
      name: "exactly one of many concurrent claims wins",
      async run(s, ctx) {
        await s.add(jobOf(s));
        const claims = await Promise.all(
          Array.from({ length: 8 }, () => s.jobs.claim("job-1", LEASE_S)),
        );
        ctx.equal(claims.filter((c) => attemptOf(c) !== undefined).length, 1);
        ctx.equal(
          claims.filter((c) => c === null).length,
          7,
          "the others are refused, not unknown",
        );
      },
    },
    {
      name: "a held claim blocks others until its lease ends, and the next claim counts attempt 2",
      async run(s, ctx) {
        await s.add(jobOf(s));
        await s.jobs.claim("job-1", LEASE_S);
        await s.advance(LEASE_S * 1000 - 1);
        ctx.equal(await s.jobs.claim("job-1", LEASE_S), null, "inside the lease");
        await s.advance(1);
        ctx.equal(attemptOf(await s.jobs.claim("job-1", LEASE_S)), 2, "after the lease");
      },
    },
    {
      name: "a sent job is never claimed again",
      async run(s, ctx) {
        await s.add(jobOf(s));
        await s.jobs.claim("job-1", LEASE_S);
        ctx.equal(await s.jobs.sent("job-1", 1), true, "the latest claim's sent applies");
        await s.advance(LEASE_S * 1000);
        ctx.equal(await s.jobs.claim("job-1", LEASE_S), null);
      },
    },
    {
      name: "a job failed without a next time is never claimed again",
      async run(s, ctx) {
        await s.add(jobOf(s));
        await s.jobs.claim("job-1", LEASE_S);
        ctx.equal(await s.jobs.failed("job-1", 1, null), true, "the latest claim's failed applies");
        await s.advance(LEASE_S * 1000);
        ctx.equal(await s.jobs.claim("job-1", LEASE_S), null);
      },
    },
    {
      name: "a job failed with a next time is claimable from then, not before",
      async run(s, ctx) {
        await s.add(jobOf(s));
        await s.jobs.claim("job-1", LEASE_S);
        await s.jobs.failed("job-1", 1, s.now() + 30_000);
        await s.advance(29_999);
        ctx.equal(await s.jobs.claim("job-1", LEASE_S), null, "before nextAt");
        await s.advance(1);
        ctx.equal(attemptOf(await s.jobs.claim("job-1", LEASE_S)), 2, "at nextAt");
      },
    },
    {
      name: "a stale claim's failed neither releases nor revives a job a later claim holds",
      async run(s, ctx) {
        await s.add(jobOf(s));
        await s.jobs.claim("job-1", LEASE_S);
        await s.advance(LEASE_S * 1000);
        ctx.equal(attemptOf(await s.jobs.claim("job-1", LEASE_S)), 2, "a later claim");
        ctx.equal(await s.jobs.failed("job-1", 1, s.now()), false, "the stale failed is refused");
        ctx.equal(await s.jobs.claim("job-1", LEASE_S), null, "the later lease still holds");
        ctx.equal(await s.jobs.sent("job-1", 2), true, "the later claim's sent applies");
        ctx.equal(
          await s.jobs.failed("job-1", 2, s.now()),
          false,
          "a finished job is not released",
        );
        await s.advance(LEASE_S * 1000);
        ctx.equal(await s.jobs.claim("job-1", LEASE_S), null, "finished stays finished");
      },
    },
    {
      name: "a stale claim's sent does not finish a job a later claim holds",
      async run(s, ctx) {
        await s.add(jobOf(s));
        await s.jobs.claim("job-1", LEASE_S);
        await s.advance(LEASE_S * 1000);
        await s.jobs.claim("job-1", LEASE_S);
        ctx.equal(await s.jobs.sent("job-1", 1), false, "the stale sent is refused");
        await s.jobs.failed("job-1", 2, s.now());
        ctx.equal(
          attemptOf(await s.jobs.claim("job-1", LEASE_S)),
          3,
          "still due after the release",
        );
      },
    },
    {
      name: "a job's send options come back with it",
      async run(s, ctx) {
        const job: NewPushJob = { ...jobOf(s), send: { ttlS: 60, urgency: "high", topic: "chat" } };
        await s.add(job);
        ctx.equal(await s.jobs.claim(job.id, LEASE_S), { ...job, attempt: 1 });
      },
    },
    {
      name: "jobs are isolated",
      async run(s, ctx) {
        await s.add(jobOf(s, "job-1"));
        await s.add(jobOf(s, "job-2"));
        await s.jobs.claim("job-1", LEASE_S);
        const second = await s.jobs.claim("job-2", LEASE_S);
        ctx.equal(typeof second === "object" ? second?.id : second, "job-2");
      },
    },
  ],
);

export const describePushJobStoreConformance = (
  make: Make<PushJobStoreSubject>,
  api: TestApi,
  o?: RunOptions,
): void => runContract(pushJobStoreContract, make, api, o);

// ---- key-file ------------------------------------------------------------------------------------------

/** A KeyFileSeam and a path for each name in a place of its own (empty at the start). */
export interface KeyFileSubject {
  fs: KeyFileSeam;
  path: (name: string) => string;
}

const kindOf = (r: { ok: boolean; error?: { kind: string } }): string =>
  r.ok ? "ok" : (r.error?.kind ?? "?");

export const keyFileContract: Contract<KeyFileSubject> = defineContract("key-file", [
  {
    name: "a missing file reads as not_found",
    run(s, ctx) {
      const { fs } = s;
      ctx.equal(kindOf(fs.read(s.path("missing.json"))), "not_found");
    },
  },
  {
    name: "create makes a missing file, also in a missing folder, and read returns its text",
    run(s, ctx) {
      const { fs } = s;
      const p = s.path("keys/vapid.json");
      ctx.equal(fs.create(p, "first\n"), { ok: true, value: "created" });
      ctx.equal(fs.read(p), { ok: true, value: "first\n" });
    },
  },
  {
    name: "create of an existing file is exists, and the first text stands",
    run(s, ctx) {
      const { fs } = s;
      const p = s.path("vapid.json");
      fs.create(p, "first");
      ctx.equal(fs.create(p, "second"), { ok: true, value: "exists" });
      ctx.equal(fs.read(p), { ok: true, value: "first" });
    },
  },
  {
    name: "write replaces an existing file and makes a missing one",
    run(s, ctx) {
      const { fs } = s;
      const p = s.path("vapid.json");
      ctx.equal(fs.write(p, "one").ok, true);
      ctx.equal(fs.write(p, "two").ok, true);
      ctx.equal(fs.read(p), { ok: true, value: "two" });
    },
  },
]);

export const describeKeyFileConformance = (
  make: Make<KeyFileSubject>,
  api: TestApi,
  o?: RunOptions,
): void => runContract(keyFileContract, make, api, o);
