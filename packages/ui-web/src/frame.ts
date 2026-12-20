import { createElement, type ReactElement, useLayoutEffect, useRef } from "react";
export interface FrameProps {
  className?: string;
  title: string;
  src?: string;
  srcDoc?: string;
  onError: () => void;
  onLoad?: () => void;
}
export function Frame(props: FrameProps): ReactElement {
  const ref = useRef<HTMLIFrameElement>(null);
  useLayoutEffect(() => {
    const frame = ref.current;
    const fail = () => props.onError();
    frame?.addEventListener("error", fail);
    return () => frame?.removeEventListener("error", fail);
  }, [props.onError]);
  const { onError, ...attributes } = props;
  return createElement("iframe", {
    ...attributes,
    ref,
    sandbox: "",
    referrerPolicy: "no-referrer",
    role: "document",
    onError,
  });
}
