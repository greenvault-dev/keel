import { type Random, randomToken } from "@keel-kit/base";
import type { Form } from "@keel-kit/ui-contracts";
import {
  type DisplayMode,
  FORM_BREAKPOINT_PX,
  type FormSource,
  type KeyValueStorage,
  safeStorage,
} from "./index.ts";

export function browserStorage(
  kind: "local" | "session",
  win: Pick<Window, "localStorage" | "sessionStorage"> = window,
): KeyValueStorage | null {
  try {
    const s = kind === "local" ? win.localStorage : win.sessionStorage;
    // Check access without writing a probe key.
    if (!s || !Number.isInteger(s.length)) return null;
    s.getItem("");
    return safeStorage({
      get: (key) => s.getItem(key),
      set: (key, value) => s.setItem(key, value),
      remove: (key) => s.removeItem(key),
      keys() {
        const keys: string[] = [];
        for (let i = 0; i < s.length; i++) {
          const key = s.key(i);
          if (key !== null) keys.push(key);
        }
        return keys;
      },
    });
  } catch {
    return null;
  }
}

export function displayMode(win: Window = window): DisplayMode {
  const n = win.navigator;
  return {
    standalone:
      ("standalone" in n && n.standalone === true) ||
      win.matchMedia("(display-mode: standalone)").matches,
    ios:
      /iPhone|iPad|iPod/u.test(n.userAgent) ||
      (/Macintosh/u.test(n.userAgent) && n.maxTouchPoints > 1),
  };
}

const TAB_KEY = "keel.tab";
export function tabId(session: KeyValueStorage, random: Random): string {
  const stored = session.get(TAB_KEY);
  if (stored) return stored;
  const id = randomToken(random, 16);
  session.set(TAB_KEY, id);
  return id;
}

export function widthFormSource(win: Window = window): FormSource {
  const query = win.matchMedia(`(min-width: ${FORM_BREAKPOINT_PX}px)`);
  const get = (): Form => (query.matches ? "desktop" : "phone");
  return {
    get,
    subscribe(cb) {
      const listener = (): void => cb(get());
      query.addEventListener("change", listener);
      return () => query.removeEventListener("change", listener);
    },
  };
}
