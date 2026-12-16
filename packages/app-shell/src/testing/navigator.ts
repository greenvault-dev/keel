import { createLayerHost, type Navigator, type Route } from "../index.ts";
export function memoryNavigator(home = "home"): Navigator {
  const stack: Route[] = [{ page: home, params: {}, search: {} }],
    subs = new Set<() => void>(),
    layers = createLayerHost("pages");
  function notify() {
    for (const cb of subs) cb();
  }
  return {
    layers,
    current: () => stack.at(-1) ?? { page: home, params: {}, search: {} },
    subscribe(cb) {
      subs.add(cb);
      return () => subs.delete(cb);
    },
    go(route, o) {
      if (o?.replace) stack.pop();
      stack.push(route);
      notify();
    },
    back(fallback) {
      if (layers.dismiss()) return;
      if (stack.length > 1) stack.pop();
      else stack[0] = { page: fallback, params: {}, search: {} };
      notify();
    },
  };
}
