// The registry read, api-diff's only seam: the latest published version of a package and its tarball.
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

const reasonOf = (error: unknown): string => (error instanceof Error ? error.name : "error");

/** A registry read over the npm registry protocol (packument, then the latest tarball). */
export function npmRegistry(o: NpmRegistryOptions): RegistryRead {
  const base = (o.url ?? DEFAULT_REGISTRY).replace(/\/+$/, "");
  const init = o.signal === undefined ? {} : { signal: o.signal };
  return {
    async latest(name) {
      let response: Response;
      try {
        response = await o.fetch(`${base}/${name.replace("/", "%2f")}`, init);
      } catch (error) {
        return err(
          RegistryFailures.make("unreachable", `cannot reach the registry for ${name}`, {
            name,
            reason: reasonOf(error),
          }),
        );
      }
      if (response.status === 404) return ok(undefined);
      if (!response.ok)
        return err(
          RegistryFailures.make(
            "bad_response",
            `the registry answered ${response.status} for ${name}`,
            {
              name,
              status: response.status,
            },
          ),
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
        return err(
          RegistryFailures.make("unreachable", `cannot download the tarball of ${name}`, {
            name,
            reason: reasonOf(error),
          }),
        );
      }
      if (!tarball.ok)
        return err(
          RegistryFailures.make(
            "bad_response",
            `the tarball of ${name} answered ${tarball.status}`,
            {
              name,
              status: tarball.status,
            },
          ),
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
