import type { Cancel } from "@keel-kit/base";
import type { Hold } from "./draft.ts";

/** Register only while work is outstanding. The browser decides whether to prompt. */
export function guardReload(win: EventTarget, managed?: { hold(reason: string): Cancel }): Hold {
  return (reason) => {
    const release = managed?.hold(reason);
    // Each concurrent document owns a separate listener.
    const warn = (event: Event) => {
      if (event.currentTarget === win) event.preventDefault();
    };
    win.addEventListener("beforeunload", warn);
    return () => {
      win.removeEventListener("beforeunload", warn);
      release?.();
    };
  };
}
