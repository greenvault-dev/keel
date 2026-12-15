import type { Clock } from "@keel-kit/base";
import { redactUrl } from "@keel-kit/log/redact";

export type UrlRule = RegExp | ((url: URL) => boolean);
export interface FenceRules {
  allowHosts?: readonly string[];
  forbidden: readonly UrlRule[];
}
export interface Hit {
  url: string;
  at: number;
  reason: "host" | "forbidden" | "invalid";
}
export interface FenceRoute {
  request(): { url(): string };
  abort(code: string): Promise<void>;
  fallback(): Promise<void>;
}
type Handler = (route: FenceRoute) => Promise<void>;
interface Target {
  route(pattern: string, fn: Handler): Promise<unknown>;
  unroute(pattern: string, fn: Handler): Promise<unknown>;
}
export interface Fence {
  readonly hits: readonly Hit[];
  install(target: Target): Promise<() => Promise<void>>;
}
export function createFence(
  rules: FenceRules,
  deps: { clock: Clock; onBlocked?(hit: Hit): void },
): Fence {
  const hits: Hit[] = [];
  function blocked(raw: string): Hit["reason"] | undefined {
    try {
      const url = new URL(raw);
      if (rules.allowHosts && !rules.allowHosts.includes(url.hostname)) return "host";
      if (
        rules.forbidden.some((r) =>
          typeof r === "function" ? r(url) : new RegExp(r).test(url.href),
        )
      )
        return "forbidden";
    } catch {
      return "invalid";
    }
    return undefined;
  }
  async function intercept(route: FenceRoute) {
    const raw = route.request().url();
    const reason = blocked(raw);
    if (!reason) return route.fallback();
    const hit = { at: deps.clock.now(), url: redactUrl(raw), reason };
    hits.push(hit);
    await route.abort("blockedbyclient");
    deps.onBlocked?.(hit);
  }
  return {
    hits,
    async install(target) {
      // Each installation owns its handler so removal leaves other installations intact.
      const handler = intercept.bind(target);
      await target.route("**/*", handler);
      return async () => {
        await target.unroute("**/*", handler);
      };
    },
  };
}
