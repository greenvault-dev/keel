// ui-contracts/testing/preference-source (neutral): a PreferenceSource the test drives.

import type { Cancel } from "@keel-kit/base";
import { deepFreeze, freezeAll } from "../frozen.ts";
import type { PreferenceSource, Preferences } from "../seams.ts";

export interface FakePreferenceSource extends PreferenceSource {
  /** Changes the preferences and calls every subscriber with them. */
  set(p: Partial<Preferences>): void;
}

/** Light, full motion and transparency, normal contrast, a fine pointer: the fake's starting point. */
export const PREFERENCES_DEFAULT: Preferences = {
  scheme: "light",
  reducedMotion: false,
  reducedTransparency: false,
  increasedContrast: false,
  pointer: "fine",
};

/** A fake PreferenceSource starting at `init` over PREFERENCES_DEFAULT. */
export function fakePreferenceSource(init?: Partial<Preferences>): FakePreferenceSource {
  let now: Preferences = { ...PREFERENCES_DEFAULT, ...init };
  const subscribers = new Set<(p: Preferences) => void>();
  return {
    get: () => now,
    set(p) {
      now = { ...now, ...p };
      for (const cb of Array.from(subscribers)) cb(now);
    },
    subscribe(cb): Cancel {
      const entry = (p: Preferences): void => cb(p);
      subscribers.add(entry);
      return () => {
        subscribers.delete(entry);
      };
    },
  };
}

deepFreeze(PREFERENCES_DEFAULT);

freezeAll(PREFERENCES_DEFAULT);
