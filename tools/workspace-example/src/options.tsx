import { type MessageRef, msg } from "@keel-kit/copy";
import { useReport } from "@keel-kit/report-ui";
import type { OptionsProps } from "@keel-kit/workspace";
import { useState } from "react";
import { exampleCopy } from "./copy.ts";
import { client, reports, useAccess } from "./host.tsx";
import { custom } from "./place.ts";
import { setView, useView } from "./settings.ts";
import { ui, useForm } from "./surface.tsx";

const { controls } = client;

function Arrangement() {
  const { main, secondarySide, rail } = useView();
  return (
    <>
      <ui.Segmented
        labelled
        size="sm"
        label={msg(exampleCopy, "layout")}
        value={main}
        options={[
          { value: "report", label: msg(exampleCopy, "reportLarge") },
          { value: "chat", label: msg(exampleCopy, "chatLarge") },
        ]}
        onChange={(value) => setView({ main: value === "chat" ? "chat" : "report" })}
      />
      <ui.Segmented
        labelled
        size="sm"
        label={msg(exampleCopy, main === "chat" ? "reportSide" : "chatSide")}
        value={secondarySide}
        options={[
          { value: "left", label: msg(exampleCopy, "left") },
          { value: "right", label: msg(exampleCopy, "right") },
        ]}
        onChange={(value) => setView({ secondarySide: value === "left" ? "left" : "right" })}
      />
      <ui.Switch
        label={msg(exampleCopy, "rail")}
        checked={rail}
        onChange={(on) => setView({ rail: on })}
      />
    </>
  );
}

/** The setting belongs to the report, so it holds for every chat about it. */
function SuggestOnly({ documentId }: { documentId: string }) {
  const report = reports.openReport(client, documentId);
  const { state, deciding } = useReport(report);
  const { readonly } = useAccess();
  return (
    <ui.Switch
      label={msg(exampleCopy, "suggestOnly")}
      checked={!!state?.suggestOnly}
      disabled={readonly || !state || deciding}
      onChange={(suggestOnly) => void report.draft.command({ kind: "configure", suggestOnly })}
    />
  );
}

function Appearance({ mouse }: { mouse: boolean }) {
  const { mode, locale, nativeMenus } = useView();
  const theme = ui.useThemeChoice();
  return (
    <>
      <ui.Segmented
        labelled
        size="sm"
        label={msg(exampleCopy, "colours")}
        value={mode}
        options={(["system", "light", "dark"] as const).map((value) => ({
          value,
          label: msg(exampleCopy, value),
        }))}
        onChange={(value) =>
          theme.set({ mode: value === "light" || value === "dark" ? value : "system" })
        }
      />
      <ui.Segmented
        labelled
        size="sm"
        label={msg(exampleCopy, "language")}
        value={locale}
        options={[
          { value: "en", label: { data: "English" } },
          { value: "de", label: { data: "Deutsch" } },
        ]}
        onChange={(value) => setView({ locale: value === "de" ? "de" : "en" })}
      />
      {mouse && (
        <ui.Switch
          label={msg(exampleCopy, "native")}
          checked={nativeMenus}
          onChange={(on) => setView({ nativeMenus: on })}
        />
      )}
    </>
  );
}

/** Each task has its own limit. One that reaches it waits until somebody raises it. */
function Limit() {
  const { limit, readonly } = useAccess();
  const [failed, tell] = useState(false);
  async function change(on: boolean) {
    tell(false);
    try {
      await controls.set("limit", on);
    } catch {
      tell(true);
    }
  }
  return (
    <>
      <ui.Switch
        label={msg(exampleCopy, "limit")}
        checked={limit}
        disabled={readonly}
        onChange={(on) => void change(on)}
      />
      {failed && <ui.LiveRegion text={msg(exampleCopy, "error")} />}
    </>
  );
}

type Trial = "failure" | "panel" | "stale";
/** Situations that are hard to meet by chance. */
function Trials({ documentId }: { documentId: string | undefined }) {
  const { readonly, hideSource } = useAccess();
  const [busy, wait] = useState<Trial | "access">();
  const [said, say] = useState<MessageRef>();
  async function run(name: Trial | "access", change: () => Promise<void>) {
    wait(name);
    say(undefined);
    try {
      await change();
      if (name !== "access") say(msg(exampleCopy, `${name}Set` as const));
    } catch {
      say(msg(exampleCopy, "error"));
    }
    wait(undefined);
  }
  const trial = (name: Trial, act: () => Promise<void>, disabled = false) => (
    <ui.Button
      variant="secondary"
      busy={busy === name}
      disabled={disabled}
      label={msg(exampleCopy, name)}
      onPress={() => void run(name, act)}
    />
  );
  return (
    <ui.Stack gap={3}>
      <ui.Section>
        <ui.Switch
          label={msg(exampleCopy, "access")}
          checked={readonly}
          onChange={(on) => void run("access", () => controls.set("readonly", on))}
        />
        <ui.Switch
          label={msg(exampleCopy, "hide")}
          checked={hideSource}
          onChange={(on) => void run("access", () => controls.set("hideSource", on))}
        />
      </ui.Section>
      <ui.Stack gap={2} align="start">
        {trial("failure", () => controls.interruptSave())}
        {trial("panel", () => controls.failPanel())}
        {documentId && trial("stale", () => controls.stale(documentId), readonly)}
      </ui.Stack>
      <ui.LiveRegion text={said ?? { data: "" }} />
    </ui.Stack>
  );
}

export function Options({ documentId }: OptionsProps) {
  // A phone shows one pane at a time, so there is nothing to arrange. It has no right-click either.
  const desktop = useForm() === "desktop";
  const [trying, tryOut] = useState(false);
  return (
    <ui.Stack gap={3} align="stretch">
      <ui.Section>
        {desktop && !custom && <Arrangement />}
        {documentId && <SuggestOnly documentId={documentId} />}
        <Limit />
        <Appearance mouse={desktop} />
      </ui.Section>
      <ui.Inline>
        <ui.Button
          variant="link"
          size="sm"
          label={msg(exampleCopy, "trial")}
          onPress={() => tryOut(true)}
        />
      </ui.Inline>
      {trying && (
        <ui.Sheet
          open
          kind="modal"
          initialFocus="first"
          title={msg(exampleCopy, "trial")}
          onDismiss={() => tryOut(false)}
        >
          <Trials documentId={documentId} />
        </ui.Sheet>
      )}
    </ui.Stack>
  );
}
