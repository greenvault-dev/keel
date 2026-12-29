import { msg } from "@keel-kit/copy";
import { CopyProvider } from "@keel-kit/copy/react";
import { widthFormSource } from "@keel-kit/device/web";
import { harnessThemes } from "@keel-kit/theme/fixtures";
import { uiCopy, uiWord } from "@keel-kit/ui-contracts";
import { SAMPLE_REGISTRY as base } from "@keel-kit/ui-contracts/specimens";
import { createUi, type UiProviderProps } from "@keel-kit/ui-web";
import { type ComponentProps, useEffect, useMemo, useSyncExternalStore } from "react";
import { exampleCopy } from "./copy.ts";
import { preferencesFor, useView } from "./settings.ts";

export const registry = {
  ...base,
  actions: {
    ...base.actions,
    rename: base.actions.more,
    remove: base.actions.discard,
    // The row stays after a swipe and offers the opposite, so this is a toggle.
    undo: {
      label: uiWord("undo"),
      inverseLabel: uiWord("redo"),
      icon: "undo",
      tone: "accent",
      commit: "toggle",
      reversal: "inverse",
    },
  },
  rowKinds: {
    ...base.rowKinds,
    thread: { leading: ["rename"], trailing: ["remove"] },
    result: { leading: [], trailing: ["undo"] },
  },
  speakers: {
    ...base.speakers,
    person: { ...base.speakers.person, label: msg(exampleCopy, "person") },
    assistant: { ...base.speakers.assistant, label: msg(exampleCopy, "assistant") },
  },
} as const;
export const ui = createUi(registry);
export function Surface({
  namespaces = [],
  packs,
  theme = "paper",
  menuPolicy,
  ...props
}: Omit<UiProviderProps, "themes" | "preferences"> & {
  namespaces?: ComponentProps<typeof CopyProvider>["namespaces"];
  packs?: ComponentProps<typeof CopyProvider>["packs"];
  theme?: string;
}) {
  const { locale, nativeMenus } = useView();
  const preferences = useMemo(() => preferencesFor(theme), [theme]);
  // What reads the page aloud takes its voice from here.
  useEffect(() => {
    document.documentElement.lang = locale;
  }, [locale]);
  return (
    <CopyProvider
      namespaces={[uiCopy, ...namespaces]}
      packs={packs}
      defaultLocale="en"
      systemLocales={() => [locale]}
    >
      <ui.UiProvider
        {...props}
        menuPolicy={(...menu) => (nativeMenus ? "native" : (menuPolicy?.(...menu) ?? menu[1]))}
        themes={harnessThemes}
        preferences={preferences}
      >
        {props.children}
      </ui.UiProvider>
    </CopyProvider>
  );
}

export const form: ReturnType<typeof widthFormSource> = widthFormSource();
const subscribeForm = (cb: () => void) => form.subscribe(cb);
export function useForm() {
  return useSyncExternalStore(subscribeForm, () => form.get());
}
