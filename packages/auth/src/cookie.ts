import type { RuntimeMode } from "@keel-kit/env";
import { isLoopbackHost } from "@keel-kit/http-guard";
import {
  defineFailures,
  err,
  type FailureOf,
  type Failures,
  invariant,
  ok,
  type Result,
} from "@keel-kit/result";
import { z } from "zod";
import type { CookieScope } from "./model.ts";
export interface CookieSpec {
  readonly name: string;
  readonly scope: CookieScope;
  read(req: Request): string[];
  set(token: string): string;
  clear(): string[];
}
export function sessionCookieSpec(o: {
  baseName: string;
  scope: CookieScope;
  alsoClear?: readonly CookieScope[];
}): CookieSpec {
  invariant(
    /^[a-zA-Z0-9_-]+$/.test(o.baseName) && !/^__(host|secure)-/i.test(o.baseName),
    "invalid cookie base name",
  );
  function spec(scope: CookieScope) {
    const name = (scope.kind === "host" ? "__Host-" : "") + o.baseName;
    let attrs = "; Path=/; HttpOnly; SameSite=Lax";
    if (scope.kind !== "loopback") attrs += "; Secure";
    if (scope.kind === "domain") {
      invariant(/^\.?[a-z0-9-]+(?:\.[a-z0-9-]+)+$/i.test(scope.domain), "invalid cookie domain");
      attrs += "; Domain=" + scope.domain;
    }
    return { name, attrs };
  }
  const { name, attrs } = spec(o.scope);
  const clear = [o.scope, ...(o.alsoClear ?? [])]
    .map(spec)
    .map((s) => s.name + "=; Max-Age=0" + s.attrs);
  return Object.freeze({
    name,
    scope: Object.freeze({ ...o.scope }),
    read(req: Request) {
      return (req.headers.get("cookie") ?? "")
        .split(";")
        .map((s) => s.trim())
        .filter((s) => s.startsWith(name + "="))
        .map((s) => s.slice(name.length + 1));
    },
    set(token: string) {
      invariant(/^[\w-]+$/.test(token), "invalid cookie token");
      return name + "=" + token + attrs;
    },
    clear: () => [...clear],
  });
}
export const BypassFailures: Failures<{ bypass_refused: {} }> = defineFailures({
  bypass_refused: z.object({}),
});
export type BypassRefused = FailureOf<typeof BypassFailures>;
export function local(host: string): boolean {
  return isLoopbackHost(host, { subdomains: false });
}
let mint: (id: string, cookie: CookieSpec) => DevBypass;
const proofs = new WeakMap<DevBypass, CookieSpec>();
export class DevBypass {
  readonly #id: string;
  get accountId(): string {
    return this.#id;
  }
  private constructor(id: string) {
    this.#id = id;
  }
  static {
    mint = (id, cookie) => {
      const proof = new DevBypass(id);
      proofs.set(proof, cookie);
      Object.freeze(proof);
      return proof;
    };
  }
}
export function armed(proof: DevBypass, cookie: CookieSpec): boolean {
  return proofs.get(proof) === cookie;
}
export function armDevBypass(o: {
  mode: RuntimeMode;
  bindHost: string;
  cookie: CookieSpec;
  publicOrigin?: string;
  accountId: string;
}): Result<DevBypass, BypassRefused> {
  if (
    (o.mode !== "development" && o.mode !== "test") ||
    !local(o.bindHost) ||
    o.cookie.scope.kind !== "loopback" ||
    o.publicOrigin !== undefined ||
    !o.accountId
  )
    return err(
      BypassFailures.make(
        "bypass_refused",
        "dev bypass requires local development without a public origin",
      ),
    );
  return ok(mint(o.accountId, o.cookie));
}
