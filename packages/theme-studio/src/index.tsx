import { type Clock, systemClock } from "@keel-kit/base";
import type { Label } from "@keel-kit/copy";
import {
  parseTheme,
  resolveTheme,
  type Theme,
  type ThemeDocument,
  themeSet,
} from "@keel-kit/theme";
import { themePreset } from "@keel-kit/theme/authoring";
import {
  contrastReport,
  DENSITIES,
  MATERIAL_SURFACES,
  MATERIALS,
  MODES,
  type Mode,
} from "@keel-kit/tokens";
import { FORMS, type Form, type UiRegistry } from "@keel-kit/ui-contracts";
import { memoryPreferenceStore } from "@keel-kit/ui-contracts/testing/preference-store";
import { createUi, type WebUi } from "@keel-kit/ui-web";
import { Catalog } from "@keel-kit/ui-web/catalog";
import { type JSX, type ReactNode, useEffect, useMemo, useState } from "react";
import { issueLabel, label } from "./copy.ts";
import type { PickAggregator, PreviewFrame, ThemeRecord, ThemeStore } from "./store.ts";
import { useTimeline } from "./timeline.ts";
import { Workspace } from "./workspace.tsx";

export {
  type PickAggregator,
  type PreviewFrame,
  scaffoldTheme,
  type ThemeRecord,
  type ThemeStore,
} from "./store.ts";

const sections = [
  "seeds",
  "contrast",
  "materials",
  "specimens",
  "frames",
  "compare",
  "history",
] as const;
export type StudioView = (typeof sections)[number];
export interface StudioProps {
  store: ThemeStore;
  saveNotice?: Label;
  registry: UiRegistry;
  frames?: readonly PreviewFrame[];
  aggregate?: PickAggregator;
  views?: readonly StudioView[];
  clock?: Clock;
}

const option = (value: string) => ({
  value,
  label: label(value.charAt(0).toUpperCase() + value.slice(1)),
});
const chrome = themeSet(themePreset("sea-glass"));
function Surface({
  ui,
  theme,
  mode,
  form,
  children,
}: {
  ui: WebUi<UiRegistry>;
  theme: Theme;
  mode: Mode;
  form: Form;
  children: ReactNode;
}) {
  const preferences = useMemo(
    () => memoryPreferenceStore({ theme: theme.id, mode }),
    [theme.id, mode],
  );
  const themes = useMemo(() => themeSet(theme), [theme]);
  return (
    <ui.UiProvider scoped preferences={preferences} themes={themes} form={form}>
      {children}
    </ui.UiProvider>
  );
}
export function ThemeStudio(p: StudioProps): JSX.Element {
  const ui = useMemo(() => createUi(p.registry), [p.registry]);
  const preferences = useMemo(() => memoryPreferenceStore(), []);
  return (
    <ui.UiProvider scoped themes={chrome} preferences={preferences} form="phone">
      <Editor {...p} ui={ui} />
    </ui.UiProvider>
  );
}
function numericField(
  ui: WebUi<UiRegistry>,
  title: string,
  value: number,
  change: (n: number) => void,
) {
  return (
    <ui.Field
      label={label(title)}
      value={String(value)}
      onInput={(v) => {
        if (Number.isFinite(Number(v))) change(Number(v));
      }}
    />
  );
}

function Editor({
  ui,
  store,
  saveNotice,
  frames = [],
  aggregate,
  views: restricted,
  clock = systemClock,
}: StudioProps & { ui: WebUi<UiRegistry> }) {
  const views = restricted ?? sections;
  const [records, setRecords] = useState<readonly ThemeRecord[]>([]),
    [id, select] = useState(""),
    [other, compare] = useState(""),
    [history, revisions] = useState<readonly ThemeRecord[]>([]);
  const [mode, setMode] = useState<Mode>("light"),
    [form, setForm] = useState<Form>("phone"),
    [requested, show] = useState(views[0] ?? "seeds");
  const view = views.includes(requested) ? requested : views[0];
  const [note, setNote] = useState(""),
    [status, announce] = useState(""),
    [saving, busy] = useState(false);
  const saved = records.find((r) => r.doc.id === id) ?? records[0];
  const timeline = useTimeline(saved, clock, announce);
  useEffect(() => {
    let current = true;
    setRecords([]);
    timeline.resetStore();
    select("");
    announce("");
    setNote("");
    void store
      .list()
      .then((list) => Promise.all(list.map((t) => store.load(t.id))))
      .then((rows) => {
        if (current) {
          setRecords(rows.filter((r) => r !== null));
          if (!rows.some(Boolean)) announce("No readable themes");
        }
      })
      .catch(() => {
        if (current) announce("Could not load themes");
      });
    return () => {
      current = false;
    };
  }, [store]);

  const { editing, dirty } = timeline;
  const doc = editing?.current.doc;
  const parsed = useMemo(() => doc && parseTheme(doc, "lenient"), [doc]);
  useEffect(() => {
    let current = true;
    revisions([]);
    if (store.history && saved)
      void store
        .history(saved.doc.id)
        .then((rows) => {
          if (current) revisions(rows);
        })
        .catch(() => {
          if (current) announce("History unavailable");
        });
    return () => {
      current = false;
    };
  }, [store, saved]);
  if (!editing || !doc || !saved || !parsed)
    return <ui.Text text={label(status || "Loading themes…")} />;
  const update = (d: ThemeDocument) => {
    editing.change(d);
  };
  const reset = () => {
    timeline.clear();
    announce("");
    setNote("");
  };
  const themes = records.map((r) => ({ value: r.doc.id, label: label(r.doc.label) }));
  const previous =
    records.find((r) => r.doc.id === other) ?? records.find((r) => r !== saved) ?? saved;
  const issues = parsed.ok ? parsed.value.issues : [];
  async function save(d: ThemeDocument) {
    const strict = parseTheme(d, "strict");
    if (!strict.ok) {
      announce("Resolve the issues before saving");
      return;
    }
    busy(true);
    try {
      const result = await store.save(strict.value.theme, note || undefined);
      if (!result.ok) {
        announce(result.error.message);
        return;
      }
      setRecords((rows) => rows.map((r) => (r.doc.id === d.id ? result.value : r)));

      timeline.saved(result.value);
      setNote("");
      announce("Revision saved");
    } catch {
      announce("Could not save this revision");
    } finally {
      busy(false);
    }
  }
  function choice(
    title: string,
    value: string,
    values: readonly string[],
    change: (v: string) => void,
  ) {
    return (
      <ui.Field
        kind="select"
        label={label(title)}
        value={value}
        options={values.map(option)}
        onChange={change}
      />
    );
  }
  function preview(d: ThemeDocument, title: string) {
    const result = d === doc && parsed ? parsed : parseTheme(d, "lenient");
    if (!result.ok) return <ui.Text text={label(result.error.message)} />;
    const theme = result.value.theme;
    const palette = resolveTheme(theme, mode, form).tokens;
    return (
      <Surface ui={ui} theme={theme} mode={mode} form={form}>
        <ui.Card title={label(title)} subtitle={label(theme.label + " · " + mode + " · " + form)}>
          <ui.Stack gap={3}>
            <ui.Text role="title2" text={label("Field notes")} />
            <ui.Text text={label("Three routes saved for later.")} />
            <ui.Inline wrap>
              <ui.Button
                variant="primary"
                label={label("New route")}
                onPress={() => announce("Preview • New route")}
              />
              <ui.Button
                variant="secondary"
                label={label("Browse")}
                onPress={() => announce("Preview • Browse")}
              />
            </ui.Inline>
            <ui.Inline gap={2} wrap>
              {palette.series.map((hex, i) => (
                <ui.Swatch key={i} color={{ hex }} label={label("Series " + (i + 1) + " " + hex)} />
              ))}
            </ui.Inline>
            {frames[0]?.render()}
          </ui.Stack>
        </ui.Card>
      </Surface>
    );
  }
  const { tokens: t, material: m } = doc;
  const changeTokens = (patch: Partial<typeof t>) => update({ ...doc, tokens: { ...t, ...patch } });
  const accent = t.color.accent;
  const frost = (patch: Partial<typeof m.frost>) =>
    update({ ...doc, material: { ...m, frost: { ...m.frost, ...patch } } });
  const revisionsPanel = (close?: () => void, compareRevision?: (record: ThemeRecord) => void) => (
    <ui.Stack gap={3}>
      {!history.length && <ui.Text text={label("No revisions available")} />}
      {history.map((r, i) => (
        <ui.Card
          key={i}
          title={label(new Date(r.savedAt).toISOString())}
          subtitle={label([r.by, r.doc.note].filter(Boolean).join(" · ") || r.doc.label)}
        >
          <ui.Button
            label={label("Restore as draft")}
            onPress={() => {
              timeline.restore(r);
              close?.();
              show(views[0] ?? requested);
            }}
          />
          {compareRevision && (
            <ui.Button
              variant="quiet"
              label={label("Compare")}
              onPress={() => compareRevision(r)}
            />
          )}
        </ui.Card>
      ))}
    </ui.Stack>
  );
  const notice = saveNotice && <ui.Notice placement="inline" tone="info" message={saveNotice} />;
  const inspector = (
    <ui.Stack gap={4}>
      <ui.Text role="title1" level={1} text={label("Theme studio")} />
      <ui.Grid columns="fit" minColumn={135} gap={3}>
        <ui.Field
          kind="select"
          label={label("Theme")}
          value={doc.id}
          options={themes}
          disabled={dirty || saving}
          onChange={(v) => {
            select(v);
            reset();
          }}
        />
        {view && choice("Section", view, views, (v) => show(views.find((x) => x === v) ?? view))}
      </ui.Grid>
      <ui.Inline gap={3} wrap>
        <ui.Segmented
          label={label("Mode")}
          options={MODES.map(option)}
          value={mode}
          onChange={(v) => setMode(MODES.find((x) => x === v) ?? mode)}
        />
        <ui.Segmented
          label={label("Form")}
          options={FORMS.map(option)}
          value={form}
          onChange={(v) => setForm(FORMS.find((x) => x === v) ?? form)}
        />
      </ui.Inline>
      <ui.Inline gap={3} wrap>
        <ui.Button
          variant="primary"
          label={label("Save revision")}
          busy={saving}
          onPress={() => void save(doc)}
        />
        <ui.Button variant="secondary" label={label("Reset")} disabled={saving} onPress={reset} />
      </ui.Inline>
      {notice}
      <ui.Notice
        placement="inline"
        tone={!parsed.ok || issues.length ? "danger" : "info"}
        message={label(
          [
            status,
            !parsed.ok
              ? parsed.error.message
              : issues.length
                ? issues.length + " issues"
                : "All checks passed",
          ]
            .filter(Boolean)
            .join(" · "),
        )}
      />
      {(view === "seeds" || view === "materials") && (
        <ui.Grid columns="fit" minColumn={310} gap={4}>
          {preview(doc, "Live preview")}
          {view === "seeds" ? (
            <ui.Card title={label("Colour & type")}>
              <ui.Stack gap={3}>
                <ui.Grid columns={2} gap={3}>
                  {numericField(ui, "Accent hue", accent.hue, (hue) =>
                    changeTokens({ color: { ...t.color, accent: { ...accent, hue } } }),
                  )}
                  {numericField(ui, "Chroma × 100", Math.round(accent.chroma * 100), (n) =>
                    changeTokens({ color: { ...t.color, accent: { ...accent, chroma: n / 100 } } }),
                  )}
                  {numericField(
                    ui,
                    "Text size",
                    doc.form[form].textSize ?? t.type.base,
                    (textSize) =>
                      update({
                        ...doc,
                        form: { ...doc.form, [form]: { ...doc.form[form], textSize } },
                      }),
                  )}
                  {numericField(ui, "Card radius", t.shape.card, (card) =>
                    changeTokens({ shape: { ...t.shape, card } }),
                  )}
                </ui.Grid>
                {choice("Density", doc.form[form].density ?? t.space.density, DENSITIES, (v) => {
                  const density = DENSITIES.find((x) => x === v);
                  if (density)
                    update({
                      ...doc,
                      form: { ...doc.form, [form]: { ...doc.form[form], density } },
                    });
                })}
                <ui.Field
                  label={label("Theme label")}
                  value={doc.label}
                  onInput={(v) => update({ ...doc, label: v })}
                />
              </ui.Stack>
            </ui.Card>
          ) : (
            <ui.Card title={label("Material legibility")}>
              <ui.Grid columns={2} gap={3}>
                {numericField(ui, "Opacity %", Math.round(m.frost.opacity * 100), (v) =>
                  frost({ opacity: v / 100 }),
                )}
                {numericField(ui, "Blur", m.frost.blur, (blur) => frost({ blur }))}
                {MATERIAL_SURFACES.map((s) => (
                  <ui.Field
                    key={s}
                    kind="select"
                    label={label(s)}
                    value={m.surfaces[s]}
                    options={MATERIALS.map(option)}
                    onChange={(v) => {
                      const material = MATERIALS.find((x) => x === v);
                      if (material)
                        update({
                          ...doc,
                          material: { ...m, surfaces: { ...m.surfaces, [s]: material } },
                        });
                    }}
                  />
                ))}
              </ui.Grid>
            </ui.Card>
          )}
        </ui.Grid>
      )}
      {parsed.ok && view === "contrast" && (
        <ui.Stack gap={3}>
          <ui.Text role="headline" text={label("Contrast ratio / minimum")} />
          <ui.Grid columns="fit" minColumn={235} gap={3}>
            {contrastReport(resolveTheme(parsed.value.theme, mode, form).tokens).map(
              ({ floor, ratio, pass }) => (
                <ui.Card
                  key={floor.fg + "/" + floor.bg}
                  title={label(floor.fg + " on " + floor.bg)}
                >
                  <ui.Text
                    text={label(
                      (pass ? "Pass" : "Fail") + " · " + ratio.toFixed(2) + " / " + floor.min,
                    )}
                  />
                </ui.Card>
              ),
            )}
          </ui.Grid>
        </ui.Stack>
      )}
      {view === "specimens" && parsed.ok && (
        <Catalog
          embedded
          scoped
          key={form + mode + doc.id}
          themes={themeSet(parsed.value.theme)}
          mode={mode}
          form={form}
        />
      )}
      {view === "frames" &&
        parsed.ok &&
        (frames.length ? (
          <Surface ui={ui} theme={parsed.value.theme} mode={mode} form={form}>
            <ui.Stack gap={4}>
              {frames.map((f) => (
                <ui.Card key={f.id} title={f.label}>
                  {f.render()}
                </ui.Card>
              ))}
            </ui.Stack>
          </Surface>
        ) : (
          preview(doc, "Sample frame")
        ))}
      {view === "compare" && (
        <ui.Stack gap={4}>
          <ui.Field
            kind="select"
            label={label("Compare with")}
            options={themes}
            value={previous.doc.id}
            onChange={compare}
          />
          <ui.Grid columns="fit" minColumn={305} gap={4}>
            {preview(doc, "Draft")}
            {preview(previous.doc, "Saved")}
          </ui.Grid>
          {aggregate && (
            <ui.Button
              label={label("Build consensus · " + aggregate.people.join(", "))}
              onPress={() =>
                update({ ...aggregate.consensus(records.map((r) => r.doc)), id: doc.id })
              }
            />
          )}
        </ui.Stack>
      )}
      {view === "history" && revisionsPanel()}
      {issues.map((issue, i) => (
        <ui.Notice key={i} placement="inline" tone="danger" message={issueLabel(issue)} />
      ))}
      <ui.Field label={label("Revision note")} value={note} onInput={setNote} />
      <ui.Text
        role="caption"
        text={label(
          "Last saved " +
            Math.max(0, Math.floor((clock.now() - saved.savedAt) / 60000)) +
            " min ago",
        )}
      />
    </ui.Stack>
  );

  return restricted ? (
    <ui.Inset space={3}>{inspector}</ui.Inset>
  ) : (
    <Workspace
      key={doc.id}
      ui={ui}
      editing={editing}
      parsed={parsed}
      saved={saved}
      revisions={history}
      save={() => void save(doc)}
      saving={saving}
      status={dirty && status === "Revision saved" ? "Newer changes unsaved" : status}
      history={revisionsPanel}
      inspect={inspector}
      saveNotice={notice}
    />
  );
}
