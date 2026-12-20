import { CopyProvider } from "@keel-kit/copy/react";
import { widthFormSource } from "@keel-kit/device/web";
import type { Library, TaskIndex } from "@keel-kit/documents/tasks";
import { harnessThemes } from "@keel-kit/theme/fixtures";
import { SAMPLE_REGISTRY as base } from "@keel-kit/ui-contracts/specimens";
import { memoryPreferenceStore } from "@keel-kit/ui-contracts/testing/preference-store";
import { createUi, type UiProviderProps } from "@keel-kit/ui-web";
import { type ComponentProps, useEffect, useState, useSyncExternalStore } from "react";
export const registry = {
  ...base,
  actions: { ...base.actions, rename: base.actions.more, remove: base.actions.discard },
  rowKinds: { ...base.rowKinds, thread: { leading: ["rename"], trailing: ["remove"] } },
} as const;
export const ui = createUi(registry);
const preferences = memoryPreferenceStore({ theme: "paper", mode: "light" });
const alternate = memoryPreferenceStore({ theme: "ledger", mode: "light" });
export function Surface({
  namespaces = [],
  packs,
  alternateTheme = false,
  ...props
}: Omit<UiProviderProps, "themes" | "preferences"> & {
  namespaces?: ComponentProps<typeof CopyProvider>["namespaces"];
  packs?: ComponentProps<typeof CopyProvider>["packs"];
  alternateTheme?: boolean;
}) {
  return (
    <CopyProvider
      namespaces={namespaces}
      packs={packs}
      defaultLocale="en"
      systemLocales={() => ["en"]}
    >
      <ui.UiProvider
        {...props}
        themes={harnessThemes}
        preferences={alternateTheme ? alternate : preferences}
      >
        {props.children}
      </ui.UiProvider>
    </CopyProvider>
  );
}

const form = widthFormSource();
const subscribeForm = (cb: () => void) => form.subscribe(cb);
export function useStandaloneForm() {
  return useSyncExternalStore(subscribeForm, () => form.get());
}

export function useLibrary(tasks: TaskIndex) {
  const [library, set] = useState<Library | null>();
  useEffect(() => {
    let active = true;
    void tasks.list().then((result) => {
      if (active) set(result.ok ? result.value : null);
    });
    return () => {
      active = false;
    };
  }, [tasks]);
  return library;
}
