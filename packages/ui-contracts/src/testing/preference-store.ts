// ui-contracts/testing/preference-store (neutral): a PreferenceStore in memory, which can also hold unreadable
// data and fail the way a real storage does.

import { InvariantError } from "@keel-kit/result/invariant";
import { type PreferenceStore, type ThemeChoice, themeChoiceSchema } from "../seams.ts";

export interface MemoryPreferenceStore extends PreferenceStore {
  /** Every choice saved, in order. */
  readonly saved: readonly ThemeChoice[];
  /** Replaces what is stored with data that does not read as a ThemeChoice. */
  corrupt(): void;
  /**
   * fail(true) makes storage fail underneath until fail(false): a save keeps nothing and a load reads nothing;
   * neither rejects. It is the store subject's failStorage(). Anything but a boolean throws InvariantError.
   */
  fail(on: boolean): void;
}

function readChoice(raw: unknown): ThemeChoice | null {
  const parsed = themeChoiceSchema.safeParse(raw);
  return parsed.success ? parsed.data : null;
}

/** A PreferenceStore in memory, holding `init` until the first save. */
export function memoryPreferenceStore(init?: ThemeChoice): MemoryPreferenceStore {
  let stored: unknown = init === undefined ? null : { ...init };
  let failing = false;
  const saved: ThemeChoice[] = [];
  return {
    saved,
    corrupt() {
      stored = "{ not a theme choice";
    },
    fail(on) {
      if (typeof on !== "boolean")
        throw new InvariantError(
          `memoryPreferenceStore: fail(${JSON.stringify(on)}) takes true or false`,
        );
      failing = on;
    },
    load: () => Promise.resolve(failing ? null : readChoice(stored)),
    save(c) {
      if (failing) return Promise.resolve();
      const copy: ThemeChoice = { theme: c.theme, mode: c.mode };
      stored = copy;
      saved.push(copy);
      return Promise.resolve();
    },
  };
}
