// The registry read, api-diff's only seam: the latest published version of a package and its tarball.
import { errorCode } from "@keel-kit/base";
import { err, ok, type Result } from "@keel-kit/result";
import { z } from "zod";
import { type RegistryFailure, RegistryFailures } from "./failures.ts";

/** A published version and the bytes of its tarball. */
export interface PublishedPackage {
  readonly version: string;
  readonly tarball: Uint8Array;
}

export interface RegistryRead {
  /** The latest published version of `name` (full, scoped name); undefined when nothing is published. */
  latest(name: string): Promise<Result<PublishedPackage | undefined, RegistryFailure>>;
}

/** The fetch the registry read uses; the bin passes the platform's. */
export type RegistryFetch = (
  url: string,
  init?: { readonly signal?: AbortSignal },
) => Promise<Response>;

export interface NpmRegistryOptions {
  readonly fetch: RegistryFetch;
  /** Default: the public npm registry. */
  readonly url?: string;
  readonly signal?: AbortSignal;
}

export const DEFAULT_REGISTRY = "https://registry.npmjs.org";

const packumentSchema = z.looseObject({
  "dist-tags": z.looseObject({ latest: z.string().exactOptional() }).exactOptional(),
  versions: z
    .record(z.string(), z.looseObject({ dist: z.looseObject({ tarball: z.string() }) }))
    .exactOptional(),
});

/**
 * Why a fetch failed: the system code behind it (ENOTFOUND, ECONNREFUSED), else the words of its cause (fetch
 * rejects with a bare "fetch failed" and keeps the reason there), else its own.
 */
const reasonOf = (error: unknown): string => {
  const cause = error instanceof Error ? error.cause : undefined;
  return (
    errorCode(cause) ??
    errorCode(error) ??
    (cause instanceof Error ? cause.message : undefined) ??
    (error instanceof Error ? `${error.name}: ${error.message}` : "error")
  );
};

/** A registry read over the npm registry protocol (packument, then the latest tarball). */
export function npmRegistry(o: NpmRegistryOptions): RegistryRead {
  const base = (o.url ?? DEFAULT_REGISTRY).replace(/\/+$/, "");
  const init = o.signal === undefined ? {} : { signal: o.signal };
  return {
    async latest(name) {
      let response: Response;
      const url = `${base}/${name.replace("/", "%2f")}`;
      try {
        response = await o.fetch(url, init);
      } catch (error) {
        const reason = reasonOf(error);
        return err(
          RegistryFailures.make("unreachable", `cannot reach ${url} (${reason})`, {
            name,
            reason,
          }),
        );
      }
      if (response.status === 404) return ok(undefined);
      if (!response.ok)
        return err(
          RegistryFailures.make("bad_response", `${url} answered ${response.status}`, {
            name,
            status: response.status,
          }),
        );
      let body: unknown;
      try {
        body = await response.json();
      } catch {
        return err(
          RegistryFailures.make("bad_document", `the registry document of ${name} is not JSON`, {
            name,
            issues: ["not JSON"],
          }),
        );
      }
      const doc = packumentSchema.safeParse(body);
      if (!doc.success)
        return err(
          RegistryFailures.make("bad_document", `the registry document of ${name} is invalid`, {
            name,
            issues: doc.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`),
          }),
        );
      const version = doc.data["dist-tags"]?.latest;
      if (version === undefined) return ok(undefined);
      const tarballUrl = doc.data.versions?.[version]?.dist.tarball;
      if (tarballUrl === undefined)
        return err(
          RegistryFailures.make("bad_document", `the latest version of ${name} has no tarball`, {
            name,
            issues: [`versions.${version}.dist.tarball: missing`],
          }),
        );
      let tarball: Response;
      try {
        tarball = await o.fetch(tarballUrl, init);
      } catch (error) {
        const reason = reasonOf(error);
        return err(
          RegistryFailures.make("unreachable", `cannot download ${tarballUrl} (${reason})`, {
            name,
            reason,
          }),
        );
      }
      if (!tarball.ok)
        return err(
          RegistryFailures.make("bad_response", `${tarballUrl} answered ${tarball.status}`, {
            name,
            status: tarball.status,
          }),
        );
      try {
        return ok({ version, tarball: new Uint8Array(await tarball.arrayBuffer()) });
      } catch (error) {
        return err(
          RegistryFailures.make("unreachable", `the tarball of ${name} did not arrive whole`, {
            name,
            reason: reasonOf(error),
          }),
        );
      }
    },
  };
}
