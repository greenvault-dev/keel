// The registry read contract, run against the in-memory registry the fixture tests use and against npmRegistry
// talking to a real HTTP server on the loopback address.
import { createServer, type Server } from "node:http";
import { afterEach, describe, expect, it } from "vitest";
import { npmRegistry, type PublishedPackage, type RegistryRead } from "../src/registry.ts";
import { fixedRegistry } from "./workspaces.ts";

const TARBALL = new Uint8Array([31, 139, 8, 0, 1, 2, 3]);
const PUBLISHED: ReadonlyMap<string, PublishedPackage> = new Map([
  ["@fixture/result", { version: "0.2.0", tarball: TARBALL }],
]);

let servers: Server[] = [];
afterEach(async () => {
  await Promise.all(servers.map((s) => new Promise<void>((done) => s.close(() => done()))));
  servers = [];
});

/** Serves packuments and tarballs for `published`; `status` overrides every answer when set. */
async function serve(
  published: ReadonlyMap<string, PublishedPackage>,
  status?: number,
): Promise<string> {
  let base = "";
  const server = createServer((req, res) => {
    if (status !== undefined) {
      res.writeHead(status).end();
      return;
    }
    const path = decodeURIComponent(req.url ?? "");
    if (path.startsWith("/tarballs/")) {
      const pkg = published.get(path.slice("/tarballs/".length));
      if (pkg === undefined) res.writeHead(404).end();
      else res.writeHead(200, { "content-type": "application/octet-stream" }).end(pkg.tarball);
      return;
    }
    const pkg = published.get(path.slice(1));
    if (pkg === undefined) {
      res.writeHead(404).end();
      return;
    }
    const doc = {
      name: path.slice(1),
      "dist-tags": { latest: pkg.version },
      versions: { [pkg.version]: { dist: { tarball: `${base}/tarballs/${path.slice(1)}` } } },
    };
    res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(doc));
  });
  servers.push(server);
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  const address = server.address();
  if (address === null || typeof address === "string") throw new Error("no port");
  base = `http://127.0.0.1:${address.port}`;
  return base;
}

const realFetch = (url: string, init?: { readonly signal?: AbortSignal }): Promise<Response> =>
  fetch(url, init);

const subjects: readonly {
  readonly name: string;
  readonly make: (published: ReadonlyMap<string, PublishedPackage>) => Promise<RegistryRead>;
}[] = [
  { name: "fixedRegistry", make: (published) => Promise.resolve(fixedRegistry(published)) },
  {
    name: "npmRegistry over HTTP",
    make: async (published) => npmRegistry({ fetch: realFetch, url: await serve(published) }),
  },
];

for (const subject of subjects) {
  describe(`registry read contract: ${subject.name}`, () => {
    it("returns the latest version and its tarball bytes", async () => {
      const registry = await subject.make(PUBLISHED);
      const latest = await registry.latest("@fixture/result");
      expect(latest.ok && latest.value?.version).toBe("0.2.0");
      expect(latest.ok && [...(latest.value?.tarball ?? [])]).toEqual([...TARBALL]);
    });

    it("returns undefined for a package with nothing published", async () => {
      const registry = await subject.make(PUBLISHED);
      expect(await registry.latest("@fixture/never")).toEqual({ ok: true, value: undefined });
    });
  });
}

describe("npmRegistry failures", () => {
  it("names a server error as bad_response", async () => {
    const registry = npmRegistry({ fetch: realFetch, url: await serve(PUBLISHED, 503) });
    const latest = await registry.latest("@fixture/result");
    expect(!latest.ok && latest.error.kind).toBe("bad_response");
    expect(!latest.ok && latest.error.kind === "bad_response" && latest.error.status).toBe(503);
  });

  it("names a refused connection as unreachable", async () => {
    // Port 1 on the loopback address refuses the connection, so the real fetch rejects.
    const registry = npmRegistry({ fetch: realFetch, url: "http://127.0.0.1:1" });
    const latest = await registry.latest("@fixture/result");
    expect(!latest.ok && latest.error.kind).toBe("unreachable");
    // The message names the address and the reason behind fetch's bare "fetch failed", so an offline run says
    // what it could not reach and why.
    const message = latest.ok ? "" : latest.error.message;
    expect(message).toMatch(/^cannot reach http:\/\/127\.0\.0\.1:1\/@fixture%2fresult \(.+\)$/);
    expect(message).not.toContain("fetch failed");
  });
});
