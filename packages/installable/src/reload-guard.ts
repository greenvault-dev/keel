import type { Cancel } from "@keel-kit/base";
import { createReloadHolds, type ReloadHolds } from "./index.ts";

/** Register only while work is outstanding. The browser decides whether to prompt. */
export function guardReload(
  win: EventTarget,
  managed: Pick<ReloadHolds, "hold"> = createReloadHolds(),
): ReloadHolds["hold"] {
  return (reason) => {
    const release: Cancel = managed.hold(reason);
    // Releasing one hold must leave concurrent work protected.
    const warn = (event: Event) => {
      if (event.currentTarget === win) event.preventDefault();
    };
    win.addEventListener("beforeunload", warn);
    return () => {
      win.removeEventListener("beforeunload", warn);
      release();
    };
  };
}
