import { err, ok } from "@keel-kit/result";
import { ActivateFailures, type UpdateSource } from "../index.ts";
export function memoryUpdateSource(
  current = "a",
  available = "b",
): UpdateSource & { offer(target: string): void; activated: string[] } {
  const activated: string[] = [];
  let next = available;
  return {
    current,
    activated,
    offer(target) {
      next = target;
    },
    async check() {
      return next === current ? undefined : next;
    },
    async activate(target) {
      if (target !== next) return err(ActivateFailures.make("gone", "No such update"));
      activated.push(target);
      return ok();
    },
  };
}
