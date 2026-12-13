// The in-process Presence. Single-process: a deployment with several replicas needs a shared store.

import type { Clock } from "@keel-kit/base";
import { InvariantError } from "@keel-kit/result/invariant";
import type { Presence } from "./presence.ts";

/** How long a visible report counts. The browser side reports every 20 s, so two beats may be lost. */
export const DEFAULT_PRESENCE_WINDOW_MS = 45_000;
/** The most tabs kept per owner; a new tab beyond it evicts the one heard from longest ago. */
export const DEFAULT_MAX_TABS_PER_OWNER = 50;

export interface MemoryPresenceOptions {
  clock: Pick<Clock, "now">;
  windowMs?: number;
  maxTabsPerOwner?: number;
}

/**
 * Visible tabs per owner, in memory. A visible report marks the tab until windowMs passes without
 * another; a hidden report forgets it. Stale tabs and empty owners are swept, so memory stays bounded by
 * the owners reporting within a window times maxTabsPerOwner.
 */
export function memoryPresence(o: MemoryPresenceOptions): Presence {
  const windowMs = o.windowMs ?? DEFAULT_PRESENCE_WINDOW_MS;
  const maxTabs = o.maxTabsPerOwner ?? DEFAULT_MAX_TABS_PER_OWNER;
  if (!Number.isFinite(windowMs) || windowMs <= 0)
    throw new InvariantError("memoryPresence: windowMs must be positive and finite");
  if (!Number.isSafeInteger(maxTabs) || maxTabs < 1)
    throw new InvariantError("memoryPresence: maxTabsPerOwner must be a whole number >= 1");
  const { clock } = o;
  // owner -> tab -> time of its last visible report. A Map keeps insertion order, so after a re-insert
  // on every report the first entry is the tab heard from longest ago.
  const owners = new Map<string, Map<string, number>>();
  let sweptAt = clock.now();

  const prune = (owner: string, now: number): Map<string, number> | undefined => {
    const tabs = owners.get(owner);
    if (tabs === undefined) return undefined;
    for (const [tab, at] of tabs) if (now - at >= windowMs) tabs.delete(tab);
    if (tabs.size === 0) {
      owners.delete(owner);
      return undefined;
    }
    return tabs;
  };
  const sweep = (now: number): void => {
    if (now - sweptAt < windowMs) return;
    sweptAt = now;
    for (const owner of owners.keys()) prune(owner, now);
  };

  return {
    report(owner, tab, visible) {
      const now = clock.now();
      sweep(now);
      const tabs = prune(owner, now) ?? new Map<string, number>();
      tabs.delete(tab);
      if (visible) {
        while (tabs.size >= maxTabs) {
          const oldest = tabs.keys().next();
          if (oldest.done === true) break;
          tabs.delete(oldest.value);
        }
        tabs.set(tab, now);
      }
      if (tabs.size > 0) owners.set(owner, tabs);
      else owners.delete(owner);
      return Promise.resolve();
    },
    visible(owner) {
      const now = clock.now();
      sweep(now);
      return Promise.resolve(prune(owner, now) !== undefined);
    },
  };
}
