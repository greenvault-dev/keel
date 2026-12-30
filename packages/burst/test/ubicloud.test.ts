// The Ubicloud provider against recorded shapes of its API: requests, states, errors and the project lookup.
import type { FetchLike } from "@keel-kit/base";
import { expect, it } from "vitest";
import { ubicloud } from "../src/index.ts";

interface Call {
  readonly method: string;
  readonly path: string;
  readonly body: unknown;
}

function api(answers: Readonly<Record<string, readonly [status: number, body: unknown]>>): {
  readonly calls: Call[];
  readonly fetch: FetchLike;
} {
  const calls: Call[] = [];
  return {
    calls,
    fetch: async (input, init) => {
      const path = new URL(input instanceof Request ? input.url : input).pathname;
      const method = init?.method ?? "GET";
      calls.push({
        method,
        path,
        body: typeof init?.body === "string" ? JSON.parse(init.body) : undefined,
      });
      const [status, body] = answers[`${method} ${path}`] ?? [404, { error: { message: "none" } }];
      return Promise.resolve(
        new Response(status === 204 ? null : JSON.stringify(body), { status }),
      );
    },
  };
}

const vm = {
  name: "m",
  state: "running",
  size: "standard-8",
  ip4: "192.0.2.7/32",
  unix_user: "ubi",
};
const PROJECT = { "GET /project": [200, { items: [{ id: "pj1" }], count: 1 }] } as const;
const AT = "/project/pj1/location/eu-central-h1";

it("finds the token's project once and creates a machine from a saved image", async () => {
  const { calls, fetch } = api({
    ...PROJECT,
    [`POST ${AT}/vm/m`]: [200, vm],
    [`GET ${AT}/vm/m`]: [200, vm],
  });
  const p = ubicloud({ token: "t", fetch });
  expect(await p.create({ name: "m", size: "standard-8", image: "dev", publicKey: "k" })).toEqual({
    ok: true,
    value: undefined,
  });
  expect(await p.get("m")).toMatchObject({
    ok: true,
    value: { state: "running", address: "192.0.2.7", user: "ubi" },
  });
  expect(calls.map((c) => c.path)).toEqual(["/project", `${AT}/vm/m`, `${AT}/vm/m`]);
  expect(calls[1]?.body).toEqual({
    public_key: "k",
    size: "standard-8",
    boot_image: "dev@latest",
    enable_ip4: true,
  });
});

it("reads an unknown state as waiting and a missing machine as undefined", async () => {
  const { fetch } = api({
    ...PROJECT,
    [`GET ${AT}/vm/m`]: [200, { ...vm, state: "waiting for capacity", ip4: null }],
  });
  const p = ubicloud({ token: "t", fetch });
  expect(await p.get("m")).toMatchObject({ value: { state: "waiting", address: undefined } });
  expect(await p.get("other")).toEqual({ ok: true, value: undefined });
  expect((await p.destroy("other")).ok).toBe(true);
});

it("tells a refused token from an API error, and never repeats the token", async () => {
  const refused = ubicloud({
    token: "secret-token",
    fetch: api({ "GET /project": [401, {}] }).fetch,
  });
  expect(await refused.list()).toMatchObject({ error: { kind: "unauthorized" } });
  const broken = ubicloud({
    token: "secret-token",
    fetch: api({ ...PROJECT, [`GET ${AT}/vm`]: [400, { error: { message: "quota" } }] }).fetch,
  });
  const r = await broken.list();
  expect(r).toMatchObject({ error: { kind: "provider", status: 400, message: "Ubicloud: quota" } });
  expect(JSON.stringify(r)).not.toContain("secret-token");
});

it("asks for a project when the token reaches several", async () => {
  const { fetch } = api({ "GET /project": [200, { items: [{ id: "a" }, { id: "b" }] }] });
  expect(await ubicloud({ token: "t", fetch }).list()).toMatchObject({
    error: { kind: "provider" },
  });
});

const v = (version: string, state: string, day: string): object => ({
  version,
  state,
  created_at: `2026-01-${day}T00:00:00Z`,
});

it("adds a version to a saved image and deletes the older ones", async () => {
  const image = `${AT}/machine-image/dev`;
  const { calls, fetch } = api({
    ...PROJECT,
    [`GET ${AT}/vm/m`]: [200, { ...vm, id: "vm1" }],
    [`GET ${image}/version`]: [
      200,
      { items: [v("1", "ready", "01"), v("3", "ready", "03"), v("2", "failed", "02")] },
    ],
    [`DELETE ${image}/version/1`]: [204, null],
    [`DELETE ${image}/version/2`]: [204, null],
  });
  const p = ubicloud({ token: "t", fetch });
  await p.capture("m", "dev");
  expect(calls.at(-1)).toMatchObject({ method: "POST", body: { vm: "vm1" } });
  expect(calls.at(-1)?.path).toMatch(/\/machine-image\/dev\/version\/\d{14}$/);
  expect(await p.imageState("dev")).toEqual({ ok: true, value: "ready" });
  await p.pruneImage("dev");
  expect(calls.filter((c) => c.method === "DELETE").map((c) => c.path)).toEqual([
    `${image}/version/2`,
    `${image}/version/1`,
  ]);
});
