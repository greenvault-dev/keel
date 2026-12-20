import {
  type Context,
  createContext,
  createElement,
  type ReactElement,
  useLayoutEffect,
  useRef,
} from "react";
export const DocumentStyle: Context<string> = createContext(":root{color-scheme:light dark}");

export interface FrameProps {
  className?: string;
  title: string;
  src?: string;
  srcDoc?: string;
  onError: () => void;
  onLoad?: () => void;
}
export function Frame({ onError, ...attributes }: FrameProps): ReactElement {
  const ref = useRef<HTMLIFrameElement>(null);
  useLayoutEffect(() => {
    const frame = ref.current;
    frame?.addEventListener("error", onError);
    return () => frame?.removeEventListener("error", onError);
  }, [onError]);
  return createElement("iframe", {
    ...attributes,
    ref,
    sandbox: "",
    referrerPolicy: "no-referrer",
    role: "document",
  });
}
