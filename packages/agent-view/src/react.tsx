import { createContext, type JSX, type ReactNode, useContext, useLayoutEffect } from "react";
import type { ViewDef, ViewRegistry } from "./index.ts";

const Context = createContext<ViewRegistry | null>(null);
export function AgentViewProvider(p: { registry: ViewRegistry; children: ReactNode }): JSX.Element {
  return <Context value={p.registry}>{p.children}</Context>;
}
export function useAgentView(def: ViewDef): void {
  const registry = useContext(Context);
  if (!registry) throw new Error("Mount AgentViewProvider first");
  useLayoutEffect(() => registry.register(def), [registry, def]);
}
