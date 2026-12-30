// The Ubicloud provider, over its HTTP API. A personal access token belongs to one project, which is looked
// up when the caller names none.
import type { FetchLike } from "@keel-kit/base";
import { err, ok, type Result } from "@keel-kit/result";
import { z } from "zod";
import { type BurstFailure, BurstFailures } from "./failures.ts";
import type { ImageState, Machine, MachineProvider, MachineState } from "./provider.ts";

export interface UbicloudOptions {
  /** A project's personal access token. */
  readonly token: string;
  /** Default: the token's own project. */
  readonly project?: string;
  /** Machines and images must share it. Default DEFAULT_LOCATION. */
  readonly location?: string;
  /** Default: the platform's fetch. */
  readonly fetch?: FetchLike;
  /** Default: Ubicloud's API. */
  readonly baseUrl?: string;
}

export const DEFAULT_LOCATION = "eu-central-h1";
const REQUEST_TIMEOUT_MS = 30_000;

const Vm = z.object({
  name: z.string(),
  state: z.string(),
  size: z.string(),
  ip4: z.string().nullish(),
  unix_user: z.string(),
});
const Vms = z.object({ items: z.array(Vm) });
const Projects = z.object({ items: z.array(z.object({ id: z.string() })) });
const Versions = z.object({
  items: z.array(
    z.object({ version: z.string(), state: z.string().nullish(), created_at: z.string() }),
  ),
});
const ApiError = z.object({ error: z.object({ message: z.string() }) });

const STATES: Readonly<Record<string, MachineState>> = {
  running: "running",
  stopped: "stopped",
  "stopped by admin": "stopped",
  deleting: "leaving",
};

function toMachine(vm: z.output<typeof Vm>): Machine {
  return {
    name: vm.name,
    state: STATES[vm.state] ?? "waiting",
    detail: vm.state,
    size: vm.size,
    // Ubicloud may write the address with its prefix length.
    address: vm.ip4?.split("/")[0],
    user: vm.unix_user,
  };
}

/** A stock image keeps its name; a captured one is asked for by its latest version. */
const STOCK_IMAGE = /^(gpu-)?(ubuntu|debian|almalinux)-/;

const done = (r: Result<unknown, BurstFailure>): Result<void, BurstFailure> => (r.ok ? ok() : r);
const gone = (what: string): Result<never, BurstFailure> =>
  err(BurstFailures.make("provider", `Ubicloud has no ${what}`, { status: 404 }));

export function ubicloud(o: UbicloudOptions): MachineProvider {
  const send = o.fetch ?? fetch;
  const base = o.baseUrl ?? "https://api.ubicloud.com";
  const location = o.location ?? DEFAULT_LOCATION;
  let project = o.project;

  /** undefined for a 404, and for an answer without a body. */
  async function call<T>(
    method: "GET" | "POST" | "DELETE",
    path: string,
    schema?: z.ZodType<T>,
    body?: Readonly<Record<string, unknown>>,
  ): Promise<Result<T | undefined, BurstFailure>> {
    let status: number | undefined;
    try {
      const res = await send(`${base}${path}`, {
        method,
        headers: {
          authorization: `Bearer ${o.token}`,
          accept: "application/json",
          ...(body === undefined ? {} : { "content-type": "application/json" }),
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });
      status = res.status;
      if (status === 404) return ok(undefined);
      const text = await res.text();
      if (status === 401 || status === 403 || status === 419)
        return err(BurstFailures.make("unauthorized", "Ubicloud refused the token"));
      if (!res.ok) {
        const said = ApiError.safeParse(parse(text));
        const why = said.success ? said.data.error.message : `status ${String(status)}`;
        return err(BurstFailures.make("provider", `Ubicloud: ${why}`, { status }));
      }
      return ok(schema === undefined || text === "" ? undefined : schema.parse(parse(text)));
    } catch (e) {
      const why = e instanceof z.ZodError ? "an answer burst does not understand" : "no answer";
      return err(BurstFailures.make("provider", `Ubicloud: ${why}`, { status }, e));
    }
  }

  async function root(): Promise<Result<string, BurstFailure>> {
    if (project === undefined) {
      const found = await call("GET", "/project", Projects);
      if (!found.ok) return found;
      const items = found.value?.items ?? [];
      const only = items[0];
      if (only === undefined || items.length > 1)
        return err(
          BurstFailures.make(
            "provider",
            `the token reaches ${String(items.length)} projects; name one`,
          ),
        );
      project = only.id;
    }
    return ok(`/project/${project}`);
  }

  async function at<T>(
    method: "GET" | "POST" | "DELETE",
    path: string,
    schema?: z.ZodType<T>,
    body?: Readonly<Record<string, unknown>>,
  ): Promise<Result<T | undefined, BurstFailure>> {
    const r = await root();
    return r.ok ? call(method, `${r.value}/location/${location}${path}`, schema, body) : r;
  }

  /** Newest first. */
  async function versions(
    image: string,
  ): Promise<Result<z.output<typeof Versions>["items"] | undefined, BurstFailure>> {
    const r = await at("GET", `/machine-image/${image}/version`, Versions);
    if (!r.ok) return r;
    return ok(r.value?.items.toSorted((a, b) => b.created_at.localeCompare(a.created_at)));
  }

  return {
    async create(spec) {
      const r = await at("POST", `/vm/${spec.name}`, Vm, {
        public_key: spec.publicKey,
        size: spec.size,
        boot_image: STOCK_IMAGE.test(spec.image) ? spec.image : `${spec.image}@latest`,
        enable_ip4: true,
        ...(spec.diskGib === undefined ? {} : { storage_size: spec.diskGib }),
      });
      if (!r.ok) return r;
      return r.value === undefined ? gone("such location or project") : ok();
    },
    async get(name) {
      const r = await at("GET", `/vm/${name}`, Vm);
      if (!r.ok) return r;
      return ok(r.value === undefined ? undefined : toMachine(r.value));
    },
    async list() {
      const r = await at("GET", "/vm", Vms);
      if (!r.ok) return r;
      return ok((r.value?.items ?? []).map(toMachine));
    },
    async destroy(name) {
      return done(await at("DELETE", `/vm/${name}`));
    },
    async stop(name) {
      return done(await at("POST", `/vm/${name}/stop`));
    },
    async capture(name, image) {
      const vm = await at("GET", `/vm/${name}`, z.object({ id: z.string() }));
      if (!vm.ok) return vm;
      if (vm.value === undefined) return gone(`machine ${name}`);
      const known = await versions(image);
      if (!known.ok) return known;
      const path =
        known.value === undefined
          ? `/machine-image/${image}`
          : `/machine-image/${image}/version/${new Date().toISOString().replace(/\D/g, "").slice(0, 14)}`;
      return done(await at("POST", path, undefined, { vm: vm.value.id }));
    },
    async imageState(image) {
      const r = await versions(image);
      if (!r.ok) return r;
      const newest = r.value?.[0];
      if (newest === undefined) return ok("missing");
      const state: ImageState =
        newest.state === "ready" ? "ready" : newest.state === "failed" ? "failed" : "creating";
      return ok(state);
    },
    async pruneImage(image) {
      const r = await versions(image);
      if (!r.ok) return r;
      const all = r.value ?? [];
      const keep = all.find((v) => v.state === "ready");
      if (keep === undefined) return ok();
      for (const v of all) {
        if (v === keep || v.state === "destroying") continue;
        const deleted = await at("DELETE", `/machine-image/${image}/version/${v.version}`);
        if (!deleted.ok) return deleted;
      }
      return ok();
    },
  };
}

function parse(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}
