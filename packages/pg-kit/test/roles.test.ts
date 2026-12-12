import { describe, expect, it } from "vitest";
import { type RoleSpec, rolesManifest, rolesManifestSchema } from "../src/roles.ts";
import { throwsInvariant } from "./support.ts";

const roles: RoleSpec[] = [
  {
    name: "app_rw",
    login: true,
    password: async () => "secret-value",
    secretName: "db-app-rw",
    memberOf: ["app_group"],
    connectionLimit: 20,
  },
  { name: "app_owner", login: true, bypassRls: true, password: async () => "other-secret" },
  { name: "app_group", login: false },
];

describe("rolesManifest", () => {
  it("parses with rolesManifestSchema and carries every attribute explicitly", () => {
    const manifest = rolesManifest(roles);
    expect(rolesManifestSchema.parse(JSON.parse(JSON.stringify(manifest)))).toEqual(manifest);
    expect(manifest.roles[1]).toEqual({
      name: "app_owner",
      login: true,
      bypassRls: true,
      memberOf: [],
      connectionLimit: -1,
    });
  });

  it("carries no password, only the secret's name", () => {
    const json = JSON.stringify(rolesManifest(roles));
    expect(json).not.toContain("secret-value");
    expect(json).not.toContain("other-secret");
    expect(json).not.toContain("password");
    expect(json).toContain('"secretName":"db-app-rw"');
  });

  it("is refused by the schema when a password is added", () => {
    const manifest = rolesManifest(roles);
    const withPassword = {
      ...manifest,
      roles: manifest.roles.map((r) => ({ ...r, password: "x" })),
    };
    expect(rolesManifestSchema.safeParse(withPassword).success).toBe(false);
  });

  it("treats a duplicated or malformed role as a bug", () => {
    throwsInvariant(() =>
      rolesManifest([
        { name: "a", login: true },
        { name: "a", login: false },
      ]),
    );
    throwsInvariant(() => rolesManifest([{ name: "App", login: true }]));
    throwsInvariant(() => rolesManifest([{ name: "pg_app", login: true }]));
    throwsInvariant(() => rolesManifest([{ name: "a", login: true, connectionLimit: -2 }]));
  });
});
