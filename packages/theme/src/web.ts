import { FORM_BREAKPOINT_PX } from "@keel-kit/device";
import type { Mode } from "@keel-kit/tokens";
import type { Form, PointerKind, ThemeChoice } from "@keel-kit/ui-contracts";
import { projectWeb } from "./css.ts";
import type { Theme } from "./index.ts";

export { LAYER_ORDER, projectDocument, projectWeb } from "./css.ts";

export function rootAttributes(c: {
  theme: string;
  mode: Mode;
  form: Form;
  pointer: PointerKind;
}): Readonly<Record<`data-${string}`, string>> {
  return {
    "data-theme": c.theme,
    "data-mode": c.mode,
    "data-form": c.form,
    "data-pointer": c.pointer,
  };
}

function attribute(s: string): string {
  return s
    .replaceAll("&", "&amp;")
    .replaceAll('"', "&quot;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;");
}
export function firstPaint(
  t: Theme,
  c: ThemeChoice,
  o: { storageKey: string; fonts?: readonly string[] },
): { readonly headHtml: string } {
  const links = (o.fonts ?? [])
    .map((href) => `<link rel="preload" as="font" href="${attribute(href)}" crossorigin>`)
    .join("");
  const config = JSON.stringify([
    t.id,
    c.theme === t.id ? c.mode : t.defaultMode,
    o.storageKey,
  ]).replaceAll("<", "\\u003c");
  const boot = `(()=>{const [id,fallback,key]=${config};let mode=fallback;
try{const saved=JSON.parse(localStorage.getItem(key));if(saved?.theme===id&&["system","light","dark"].includes(saved.mode))mode=saved.mode}catch{}
const matches=q=>matchMedia(q).matches;
const root=document.documentElement.dataset;
root.theme=id;root.mode=mode==="system"?(matches("(prefers-color-scheme: dark)")?"dark":"light"):mode;
root.form=matches("(min-width: ${FORM_BREAKPOINT_PX}px)")?"desktop":"phone";
root.pointer=matches("(pointer: coarse)")?"coarse":"fine"})()`;
  return { headHtml: `<style>${projectWeb(t).css}</style>${links}<script>${boot}</script>` };
}
