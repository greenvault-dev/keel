import { reference } from "@keel-kit/discovery";
import { harnessThemes } from "@keel-kit/theme/fixtures";
import { type AnySpecimen, SPECIMENS } from "@keel-kit/ui-contracts/specimens";
import { useEffect, useRef, useState } from "react";
import type { Scene } from "./preview.tsx";
import { Action, label, Sample, Select, ui } from "./ui.tsx";

function snippet(s: AnySpecimen, scene: Scene) {
  return `import "@keel-kit/ui-web/styles.css";
import { createUi } from "@keel-kit/ui-web";
import { specimen } from "@keel-kit/ui-web/catalog";
import { uiCopy } from "@keel-kit/ui-contracts";
import { SAMPLE_REGISTRY, SPECIMENS } from "@keel-kit/ui-contracts/specimens";
import { memoryPreferenceStore } from "@keel-kit/ui-contracts/testing/preference-store";
import { harnessThemes } from "@keel-kit/theme/fixtures";
import { CopyProvider } from "@keel-kit/copy/react";

const ui = createUi(SAMPLE_REGISTRY);
const preferences = memoryPreferenceStore({ theme: "${scene.theme}", mode: "${scene.dark ? "dark" : "light"}" });

export function Example() {
  const sample = SPECIMENS.find(s => s.name === "${s.name}");
  if (!sample) return null;
  const props = { ...sample.props, ...${JSON.stringify(scene.patch, null, 2)} };
  return <CopyProvider namespaces={[uiCopy]} defaultLocale="en">
    <ui.UiProvider themes={harnessThemes} preferences={preferences} form="${scene.phone ? "phone" : "desktop"}">
      {specimen(ui, sample.id, props)}
    </ui.UiProvider>
  </CopyProvider>;
}`;
}

function Controls({
  sample,
  patch,
  change,
}: {
  sample: AnySpecimen;
  patch: Scene["patch"];
  change: (key: string, v: unknown) => void;
}) {
  const entry = reference.components.find((c) => c.id === sample.id);
  const controls = Object.entries({ ...sample.props, ...patch }).map(
    ([key, v]: [string, unknown]) => {
      const set = (value: unknown) => change(key, value);
      if (key === "orientation" && typeof v === "string" && entry?.variants.includes(v))
        return <Select key={key} title={key} value={v} choices={entry.variants} onChange={set} />;
      if (key === "items" && sample.id === "key-value" && Array.isArray(v))
        return v.map((pair: { key: { data: string }; value: { data: string } }, index) => (
          <ui.Field
            key={pair.key.data}
            label={pair.key}
            value={pair.value.data}
            onChange={(value) => set(v.with(index, { ...pair, value: label(value) }))}
          />
        ));
      if (typeof v === "boolean")
        return <ui.Switch key={key} label={label(key)} checked={v} onChange={set} />;
      if (
        typeof v === "number" &&
        ["value", "count", "gap", "space", "minColumn", "estimateSize"].includes(key)
      )
        return (
          <label key={key}>
            {key}
            <input
              type="number"
              min={0}
              step={key === "value" ? 0.1 : 1}
              value={v}
              onChange={(e) => {
                if (e.target.validity.valid && e.target.value) set(e.target.valueAsNumber);
              }}
            />
          </label>
        );
      if (typeof v === "object" && v !== null) {
        if ("data" in v && typeof v.data === "string")
          return (
            <ui.Field
              key={key}
              label={label(key)}
              value={v.data}
              onChange={(value) => set(label(value))}
            />
          );
        if ("slot" in v && typeof v.slot === "string")
          return (
            <ui.Field
              key={key}
              label={label(key)}
              value={v.slot}
              onChange={(slot) => set({ ...v, slot })}
            />
          );
      }
      if (
        typeof v === "string" &&
        ["query", "value"].includes(key) &&
        ["field", "search", "composer"].includes(sample.id)
      )
        return <ui.Field key={key} label={label(key)} value={v} onChange={set} />;
      return null;
    },
  );
  return (
    <>
      <div className="controls">
        {controls}
        {entry?.props
          .filter((p) => p.type === "boolean" && !(p.name in sample.props) && !(p.name in patch))
          .map((p) => (
            <ui.Switch
              key={p.name}
              label={label(p.name)}
              checked={false}
              onChange={(v) => change(p.name, v)}
            />
          ))}
      </div>
      <details>
        <summary>Prop reference</summary>
        {[
          ...(entry?.props ?? []),
          ...(entry?.members.flatMap((m) =>
            m.values.includes(sample.variant ?? "") ? m.props : [],
          ) ?? []),
        ].map((p) => (
          <p key={p.name}>
            <code>
              {p.name}
              {p.optional ? "?" : ""} · {p.type}
            </code>
            <br />
            {p.doc}
          </p>
        ))}
      </details>
    </>
  );
}
export function Lab({ name }: { name: string }) {
  const sample =
    SPECIMENS.find((s) => s.name === name) ??
    SPECIMENS.find((s) => s.id === name) ??
    SPECIMENS.find((s) => s.id === "button");
  const [theme, setTheme] = useState("paper"),
    [mode, setMode] = useState("Light"),
    [size, setSize] = useState("Desktop"),
    [patch, set] = useState<Scene["patch"]>({}),
    [revision, bump] = useState(0),
    [event, show] = useState("");
  const frame = useRef<HTMLIFrameElement>(null);
  const [ready, start] = useState(false);
  useEffect(() => {
    set({});
    bump((r) => r + 1);
  }, [name]);
  const phone = size === "Phone";
  const scene = { name: sample?.name ?? "", patch, theme, dark: mode === "Dark", phone, revision };
  useEffect(() => {
    function receive(e: MessageEvent<{ ready?: boolean; text?: string }>) {
      if (e.origin !== location.origin || e.source !== frame.current?.contentWindow) return;
      if (e.data.ready) start(true);
      if (e.data.text) show(e.data.text);
    }
    window.addEventListener("message", receive);
    return () => window.removeEventListener("message", receive);
  }, []);
  useEffect(() => {
    if (ready)
      frame.current?.contentWindow?.postMessage(
        { name: sample?.name, patch, theme, dark: mode === "Dark", phone, revision },
        location.origin,
      );
  }, [ready, sample, patch, theme, mode, phone, revision]);
  if (!sample) return null;
  const entry = reference.components.find((c) => c.id === sample.id);
  const examples = SPECIMENS.filter((s) => s.id === sample.id);
  function navigate(v: string) {
    show("");
    location.hash = "playground/" + v;
  }
  return (
    <>
      <h1>Playground</h1>
      <p>
        Examples use built-in themes. To use a custom theme, export it from{" "}
        <a href="#studio">Theme studio</a> and register it in your app alongside the copied
        component. Studio shows its own sample content.
      </p>
      <div className="controls">
        <Select
          title="Primitive"
          value={sample.id}
          choices={reference.components.map((c) => c.id).toSorted()}
          onChange={navigate}
        />
        <Select
          title="Specimen"
          value={sample.name}
          choices={examples.map((s) => s.name)}
          onChange={navigate}
        />
      </div>
      <p>{entry?.summary}</p>
      <div className="controls view-controls">
        <Select title="Viewport" value={size} choices={["Desktop", "Phone"]} onChange={setSize} />
        <Select
          title="Theme"
          value={theme}
          choices={harnessThemes.themes.map((t) => t.id)}
          onChange={setTheme}
        />
        <Select title="Mode" value={mode} choices={["Light", "Dark"]} onChange={setMode} />
      </div>
      <div className="canvas">
        <iframe ref={frame} title="Interactive specimen" src="?preview" data-phone={phone} />
      </div>
      <div className="row">
        <small role="status">{event || "Preparing preview…"}</small>
        <Action onPress={() => bump(revision + 1)}>Replay</Action>
      </div>
      {sample.how && (
        <p>
          Transient state · {sample.how} Replay to repeat. Timing and final state depend on your
          browser.
        </p>
      )}
      <div className="row">
        <h2>Edit props</h2>
        <Action
          onPress={() => {
            set({});
            bump(revision + 1);
          }}
        >
          Reset props
        </Action>
      </div>
      <Controls
        sample={sample}
        patch={patch}
        change={(key, v) => {
          set({ ...patch, [key]: v });
          bump(revision + 1);
        }}
      />
      <h2>Use this specimen</h2>
      <p>
        Drop this into a TSX module. It renders the initial props. Wire event handlers in your app.
        Gestures and transient states run only in the preview.
      </p>
      <Sample code={snippet(sample, scene)} title="TSX" />
    </>
  );
}
