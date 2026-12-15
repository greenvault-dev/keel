import type { Cancel } from "@keel-kit/base";
import type { Form, ViewportSource } from "@keel-kit/ui-contracts";
import type { z } from "zod";

export interface KeyValueStorage {
  get(key: string): string | null;
  set(key: string, value: string): void;
  remove(key: string): void;
  keys(): readonly string[];
}

function attempt<T>(read: () => T, fallback: T): T {
  try {
    return read();
  } catch {
    return fallback;
  }
}
/** Reads can fail even after a successful write, for example after a permissions change. */
export function safeStorage(s: KeyValueStorage): KeyValueStorage {
  return {
    get: (key) => attempt(() => s.get(key), null),
    set: (key, value) => attempt(() => s.set(key, value), undefined),
    remove: (key) => attempt(() => s.remove(key), undefined),
    keys: () => attempt(() => s.keys(), []),
  };
}

export function prefixed(s: KeyValueStorage, prefix: string): KeyValueStorage {
  const root = prefix + ".";
  return safeStorage({
    get: (key) => s.get(root + key),
    set: (key, value) => s.set(root + key, value),
    remove: (key) => s.remove(root + key),
    keys: () =>
      s
        .keys()
        .filter((key) => key.startsWith(root))
        .map((key) => key.slice(root.length)),
  });
}

export interface StoredItem<T> {
  load(): T | undefined;
  save(v: T): void;
  clear(): void;
}
export function storedItem<T>(
  s: KeyValueStorage,
  key: string,
  schema: z.ZodType<T>,
): StoredItem<T> {
  const storage = safeStorage(s);
  function read(raw: string | null): T | undefined {
    if (raw === null) return undefined;
    try {
      return schema.safeParse(JSON.parse(raw)).data;
    } catch {
      return undefined;
    }
  }
  return {
    load: () => read(storage.get(key)),
    save(value) {
      try {
        const raw = JSON.stringify(value);
        if (raw !== undefined && read(raw) !== undefined) storage.set(key, raw);
      } catch {
        /* Unserialisable data leaves the last readable value intact. */
      }
    },
    clear: () => storage.remove(key),
  };
}

export const FORM_BREAKPOINT_PX = 768;
export function formForWidth(width: number): Form {
  return width >= FORM_BREAKPOINT_PX ? "desktop" : "phone";
}
export interface FormSource {
  get(): Form;
  subscribe(cb: (form: Form) => void): Cancel;
}
export interface DisplayMode {
  standalone: boolean;
  ios: boolean;
}

export interface KeyboardSlot {
  hold(owner: string, mode: "freeze" | "default"): Cancel;
  readonly owner: string | null;
  readonly inset: number;
  subscribe(cb: () => void): Cancel;
}

/** One live lease. Replacing it, even with the same owner name, invalidates the old cancel. */
export function createKeyboardSlot(
  viewport: ViewportSource,
  o: { defaultHeight: number },
): KeyboardSlot {
  const subscribers = new Set<() => void>();
  let active: { owner: string; mode: "freeze" | "default" } | undefined;
  let inset = 0;
  let measured = 0;
  let unsubscribe: Cancel | undefined;
  function publish(next: number, changed = false): void {
    if (next === inset && !changed) return;
    inset = next;
    for (const notify of Array.from(subscribers)) notify();
  }
  const height = (): number => (measured > 0 ? measured : o.defaultHeight);
  return {
    get owner() {
      return active?.owner ?? null;
    },
    get inset() {
      return inset;
    },
    subscribe(cb) {
      const listener = (): void => cb();
      subscribers.add(listener);
      return () => {
        subscribers.delete(listener);
      };
    },
    hold(owner, mode) {
      const lease = { owner, mode };
      // The initial synchronous sample is folded into the same notification as the acquisition.
      unsubscribe ??= viewport.subscribe((v) => {
        measured = v.keyboard;
        if (active?.mode === "default") publish(height());
      });
      const next = mode === "freeze" && active ? inset : height();
      active = lease;
      publish(next, true);
      return () => {
        if (active !== lease) return;
        active = undefined;
        unsubscribe?.();
        unsubscribe = undefined;
        measured = 0;
        publish(0, true);
      };
    },
  };
}
