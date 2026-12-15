import { useEffect, useSyncExternalStore } from "react";
import type {
  InstallPromptHandle,
  InstallState,
  Observable,
  PushController,
  PushState,
  ReloadHolds,
  Updater,
  UpdateState,
} from "./index.ts";

function useSnapshot<T>(source: Observable<T>): T {
  return useSyncExternalStore(
    (cb) => source.subscribe(cb),
    () => source.state(),
    () => source.state(),
  );
}
export function useInstall(handle: InstallPromptHandle): InstallState {
  return useSnapshot(handle);
}
export function usePush(push: PushController): PushState {
  return useSnapshot(push);
}
export function useUpdate(u: Updater): UpdateState {
  return useSnapshot(u);
}
export function useReloadHold(holds: ReloadHolds, active: boolean, reason: string): void {
  useEffect(() => (active ? holds.hold(reason) : undefined), [holds, active, reason]);
}
