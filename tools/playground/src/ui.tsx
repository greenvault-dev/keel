import { chatCopy } from "@keel-kit/chat-state";
import { defineCopy, msg } from "@keel-kit/copy";
import { CopyProvider } from "@keel-kit/copy/react";
import { reportCopy } from "@keel-kit/report-ui/commands";
import { harnessThemes } from "@keel-kit/theme/fixtures";
import { uiCopy } from "@keel-kit/ui-contracts";
import { SAMPLE_REGISTRY as base } from "@keel-kit/ui-contracts/specimens";
import { memoryPreferenceStore } from "@keel-kit/ui-contracts/testing/preference-store";
import { createUi } from "@keel-kit/ui-web";
import { workspaceCopy } from "@keel-kit/workspace/results";
import { type ReactNode, useMemo, useState } from "react";

const speakerCopy = defineCopy({
  id: "guide-speakers",
  baseLocale: "en",
  messages: { person: "You", assistant: "Assistant" },
  translations: { de: { person: "Du", assistant: "Assistent" } },
});
const registry = {
  ...base,
  speakers: {
    ...base.speakers,
    person: { ...base.speakers.person, label: msg(speakerCopy, "person") },
    assistant: { ...base.speakers.assistant, label: msg(speakerCopy, "assistant") },
  },
  actions: { ...base.actions, rename: base.actions.more, remove: base.actions.discard },
  rowKinds: { ...base.rowKinds, thread: { leading: ["rename"], trailing: ["remove"] } },
} as const;
export type GuideRegistry = typeof registry;
export const ui = createUi(registry);
export const routeCopy = defineCopy({
  id: "notebook",
  baseLocale: "en",
  messages: {
    activity: "Save the {distance} {route} route to your notebook",
    permission: "Save the {distance} {route} route to your notebook?",
    running: "Saving the {distance} {route} route to your notebook…",
    outcome: "Saved the {distance} {route} route to your notebook",
  },
  translations: {
    de: {
      activity: "Die Route {route} ({distance}) im Notizbuch speichern",
      permission: "Die Route {route} ({distance}) im Notizbuch speichern?",
      running: "Speichert die Route {route} ({distance}) im Notizbuch…",
      outcome: "Route {route} ({distance}) im Notizbuch gespeichert",
    },
  },
});
export function Provider({
  children,
  locale = "en",
  theme = "paper",
  dark = false,
  phone = false,
}: {
  children: ReactNode;
  locale?: string;
  theme?: string;
  dark?: boolean;
  phone?: boolean;
}) {
  const preferences = useMemo(
    () => memoryPreferenceStore({ theme, mode: dark ? "dark" : "light" }),
    [theme, dark],
  );
  return (
    <CopyProvider
      namespaces={[uiCopy, chatCopy, reportCopy, workspaceCopy, routeCopy, speakerCopy]}
      defaultLocale={locale}
      systemLocales={() => [locale]}
    >
      <ui.UiProvider
        themes={harnessThemes}
        preferences={preferences}
        form={phone ? "phone" : "desktop"}
      >
        {children}
      </ui.UiProvider>
    </CopyProvider>
  );
}
export const label = (data: string) => ({ data });
export function Action({
  children,
  onPress,
  primary = false,
  disabled = false,
}: {
  children: string;
  onPress: () => void;
  primary?: boolean;
  disabled?: boolean;
}) {
  return (
    <ui.Button
      variant={primary ? "primary" : "secondary"}
      disabled={disabled}
      label={label(children)}
      onPress={onPress}
    />
  );
}
export function Select({
  title,
  value,
  choices,
  onChange,
}: {
  title: string;
  value: string;
  choices: readonly string[];
  onChange: (value: string) => void;
}) {
  return (
    <ui.Field
      kind="select"
      label={label(title)}
      value={value}
      onChange={onChange}
      options={choices.map((v) => ({ label: label(v), value: v }))}
    />
  );
}
export function Sample({ code, title = "TypeScript" }: { code: string; title?: string }) {
  const [result, set] = useState<{ code: string; label: string }>();
  async function copy() {
    try {
      await navigator.clipboard.writeText(code);
      set({ code, label: "Copied" });
    } catch {
      set({ code, label: "Select text to copy" });
    }
  }
  return (
    <div className="snippet">
      <div className="row">
        <small>{title}</small>
        <Action onPress={() => void copy()}>{result?.code === code ? result.label : "Copy"}</Action>
      </div>
      <pre tabIndex={0}>{code}</pre>
    </div>
  );
}
