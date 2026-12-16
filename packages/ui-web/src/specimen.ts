import type { PrimitiveId, UiRegistry } from "@keel-kit/ui-contracts";
import { type ComponentType, createElement, type ReactNode } from "react";
import type { WebUi } from "./components.tsx";

function slot(v: unknown) {
  return v && typeof v === "object" && "slot" in v ? String(v.slot) : v;
}
export function specimen<R extends UiRegistry>(
  ui: WebUi<R>,
  id: PrimitiveId,
  input: object,
): ReactNode {
  const props: Record<string, unknown> = { ...input };
  for (const key of ["children", "preview", "body", "leading", "trailing"])
    if (key in props) props[key] = slot(props[key]);
  const render = props.renderItem;
  if (typeof render === "function")
    props.renderItem = (x: unknown, i: number) => slot(render(x, i));
  if (typeof props.src === "string" && props.src.startsWith("https://example.com/"))
    props.src =
      id === "document-frame"
        ? "about:blank"
        : 'data:image/svg+xml,%3Csvg xmlns="http://www.w3.org/2000/svg"/%3E';
  const key = id
    .split("-")
    .map((x) => x.charAt(0).toUpperCase() + x.slice(1))
    .join("");
  const Component: ComponentType<Record<string, unknown>> = Reflect.get(ui, key);
  return createElement(Component, props);
}
