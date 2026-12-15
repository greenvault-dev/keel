import type { Form } from "@keel-kit/ui-contracts";
import type { FormSource } from "../index.ts";
export interface MemoryFormSource extends FormSource {
  set(form: Form): void;
}
export function memoryFormSource(initial: Form): MemoryFormSource {
  let current = initial;
  const listeners = new Set<(f: Form) => void>();
  return {
    get: () => current,
    set(f) {
      if (current === f) return;
      current = f;
      for (const listener of Array.from(listeners)) listener(f);
    },
    subscribe(cb) {
      const listener = (f: Form): void => cb(f);
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}
