import { parseTheme, resolveChartLines, resolveTheme, type Theme } from "@keel-kit/theme";
import {
  applyPreset,
  CORNERS,
  colourTheme,
  cornerProfile,
  PRESET_IDS,
  SERIF_FACE,
  type ThemeSection,
  themeChart,
  themePreset,
} from "@keel-kit/theme/authoring";
import {
  ACCENTS,
  CHART_MARKS,
  CHART_SCHEMES,
  contrastRatio,
  DENSITIES,
  DURATION_SCALE_NAMES,
  ELEVATION_STYLES,
  GROUNDS,
  MODES,
  type PaletteSeed,
  parseHex,
  toHex,
} from "@keel-kit/tokens";
import { FORMS, type Form, type UiRegistry } from "@keel-kit/ui-contracts";
import type { WebUi } from "@keel-kit/ui-web";
import {
  download,
  ImportFile,
  Inspector,
  PaletteCards,
  RailSection,
  Scale,
  SeedInput,
  type SymbolName,
  Tool,
  Tools,
  Workbench,
} from "@keel-kit/ui-web/catalog";
import { type JSX, type ReactNode, useMemo, useState } from "react";
import { actions, issueLabel, label } from "./copy.ts";
import { projectFile, readProject, startProject } from "./project.ts";
import type { ThemeRecord } from "./store.ts";
import type { Editing } from "./timeline.ts";
import { SCENES, type Scene, Trip } from "./trip.tsx";

const title = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
const exampleSeeds = [
  ...PRESET_IDS.map((id) => startProject(themePreset(id)).palette.seed),
  toHex({ h: 86, c: 0.14, l: 0.84 }),
];
type Panel = "presets" | ThemeSection;
type Modal = "History" | "Export" | "Checks" | "Inspect";
interface Props {
  ui: WebUi<UiRegistry>;
  editing: Editing;
  parsed: ReturnType<typeof parseTheme>;
  saved: ThemeRecord;
  revisions: readonly ThemeRecord[];
  save: () => void;
  saving: boolean;
  status: string;
  history: (close: () => void, compare: (r: ThemeRecord) => void) => ReactNode;
  inspect: ReactNode;
  saveNotice: ReactNode;
}
export function Workspace({
  ui,
  editing,
  parsed,
  saved,
  revisions,
  save,
  saving,
  status,
  history,
  inspect,
  saveNotice,
}: Props): JSX.Element {
  const [panel, open] = useState<Panel | null>("presets"),
    [modal, dialog] = useState<Modal>(),
    [message, report] = useState("");
  const { current, undo, redo } = editing;
  const { locks, palette, doc } = current;
  const [baseline, select] = useState(""),
    [working, flip] = useState(false);
  const versions = revisions.length ? revisions : [saved];
  const choices = [
    ...versions.map((r, i) => ({
      value: "version-" + (versions.length - i),
      name: "v" + (versions.length - i) + " · " + r.doc.label,
      doc: r.doc,
    })),
    ...PRESET_IDS.map((id) => ({
      value: id,
      name: "Preset · " + themePreset(id).label,
      doc: themePreset(id),
    })),
  ];
  const selected = choices.find((v) => v.value === baseline) ?? choices[0];
  const [mode, light] = useState<(typeof MODES)[number]>("light"),
    [form, screen] = useState<Form>("desktop"),
    [scene, show] = useState<Scene>("Trip");
  const otherMode = mode === "light" ? "dark" : "light";
  const [still, reduce] = useState(false),
    [slow, delay] = useState(false),
    [opaque, solid] = useState(false),
    [focus, zoom] = useState(false),
    [compare, pair] = useState(false),
    [replay, play] = useState(0);
  const { tokens: t, recipes: r, material: m } = doc;
  const previous = useMemo(
    () => (compare ? parseTheme(selected?.doc, "lenient") : undefined),
    [compare, selected?.doc],
  );

  const issues = parsed.ok ? parsed.value.issues : [];
  const valid = parsed.ok && !issues.length;
  const live = parsed.ok ? resolveTheme(parsed.value.theme, mode, form).tokens : undefined;
  function step(action: (() => void) | undefined) {
    if (action) {
      action();
      flip(true);
      report("");
    }
  }
  const change: Editing["change"] = (...args) => {
    report("");
    flip(true);
    editing.change(...args);
  };
  function choose(key: Panel | null) {
    open(key);
    if (key === "surfaces" || key === "motion") {
      if (scene === "Trip") show("Bottom sheet");
    } else if (key) show("Trip");
  }
  function animate() {
    if (scene === "Trip") show("Bottom sheet");
    play(replay + 1);
  }
  function toggle(key: ThemeSection) {
    change(doc, { locks: locks.includes(key) ? locks.filter((s) => s !== key) : [...locks, key] });
  }
  function patch(edit: Partial<typeof t>, editGroup?: string) {
    change({ ...doc, tokens: { ...t, ...edit } }, {}, editGroup);
  }
  function paint(edit: Partial<PaletteSeed>) {
    const options = { ...palette, ...edit };
    change(colourTheme(doc, options), { palette: options });
  }
  function group(key: Panel, icon: SymbolName, name: string, summary: string, children: ReactNode) {
    return { key, icon, name, summary, children };
  }
  function pick<T extends string>(
    name: string,
    keys: readonly T[],
    value: string,
    pickValue: (x: T) => void,
    names?: Record<T, string>,
  ) {
    return (
      <ui.Stack gap={1}>
        <ui.Text role="label" text={label(name)} />
        <Tools name={name}>
          {keys.map((k) => (
            <Tool
              key={k}
              title={names?.[k] ?? title(k)}
              selected={k === value}
              onPress={() => pickValue(k)}
            />
          ))}
        </Tools>
      </ui.Stack>
    );
  }
  const corner = CORNERS.find((k) => cornerProfile(k).control === t.shape.control) ?? "custom";
  const face =
    t.type.display.family === t.type.mono.family
      ? "mono"
      : t.type.display.family === SERIF_FACE.family
        ? "serif"
        : "system";
  const size = (k: Form) => doc.form[k].textSize ?? t.type.base;
  const density = (k: Form) => doc.form[k].density ?? t.space.density;
  const frost = (edit: Partial<typeof m.frost>) =>
    change(
      { ...doc, material: { ...m, frost: { ...m.frost, ...edit } } },
      {},
      Object.keys(edit)[0],
    );
  const amount = Math.round((1 - m.frost.opacity) * 100);
  const presets = PRESET_IDS.map((id) => {
    const p = themePreset(id);
    return {
      label: p.label,
      hue: p.tokens.color.accent.hue,
      selected: current.preset === id,
      pick: () => {
        const next = applyPreset(doc, id, locks);
        change(
          {
            ...next,
            label: PRESET_IDS.some((i) => themePreset(i).label === doc.label) ? p.label : doc.label,
          },
          { preset: id, palette: locks.includes("colours") ? palette : startProject(p).palette },
        );
      },
    };
  });
  const groups = [
    group(
      "presets",
      "presets",
      "Presets",
      current.preset ? themePreset(current.preset).label : "Custom",
      <>
        <PaletteCards items={presets} />
        <Tool title={actions.create} icon="wand" onPress={() => choose("colours")}>
          {actions.create}
        </Tool>
        <ui.Text
          role="footnote"
          text={label(
            locks.length
              ? "Keeping " + locks.join(", ") + " across presets."
              : "Lock a section to keep its settings when you switch presets.",
          )}
        />
        {!!locks.length && (
          <Tool title={actions.unlock} onPress={() => change(doc, { locks: [] })} />
        )}
      </>,
    ),
    group(
      "colours",
      "colour",
      "Colours",
      palette.seed,
      <>
        <SeedInput
          value={palette.seed}
          change={(raw) => {
            const seed = parseHex(raw);
            if (seed) paint({ seed });
          }}
        />
        <ui.Inline gap={1}>
          {exampleSeeds.map((seed) => (
            <Tool key={seed} title={seed} onPress={() => paint({ seed })}>
              <ui.Swatch color={{ hex: seed }} />
            </Tool>
          ))}
        </ui.Inline>
        {pick("Accent", ACCENTS, palette.accent, (accent) => paint({ accent }))}
        {pick("Background", GROUNDS, palette.ground, (ground) => paint({ ground }))}
        {pick("Chart lines", CHART_SCHEMES, doc.chart?.scheme ?? "", (scheme) =>
          change({ ...doc, chart: themeChart(doc, scheme) }),
        )}
        <ui.Text
          role="footnote"
          text={label(
            (live ? "Button " + live.color["accent-fill"] + " · " : "") +
              "Chart lines use distinct colours, marks and dashes.",
          )}
        />
      </>,
    ),
    group(
      "shape",
      "shape",
      "Shape",
      title(corner),
      <>
        {pick("Corners", CORNERS, corner, (v) => patch({ shape: cornerProfile(v) }))}
        {pick(
          "Buttons",
          ["match", "pill"] as const,
          r.button.shape === "rounded" ? "match" : "pill",
          (v) =>
            change({
              ...doc,
              recipes: {
                ...r,
                button: { ...r.button, shape: v === "pill" ? "capsule" : "rounded" },
              },
            }),
          { match: "Match corners", pill: "Pill" },
        )}
        <ui.Text
          role="footnote"
          text={label(
            "Card " +
              t.shape.card +
              " px · Field " +
              t.shape.field +
              " px · Control " +
              t.shape.control +
              " px",
          )}
        />
      </>,
    ),
    group(
      "typography",
      "type",
      "Typography",
      title(face) + " · " + size(form) + " px",
      <>
        {pick("Headings", ["system", "serif", "mono"], face, (v) =>
          patch({
            type: {
              ...t.type,
              display: v === "serif" ? SERIF_FACE : v === "mono" ? t.type.mono : t.type.text,
            },
          }),
        )}
        {pick(
          "Type scale",
          ["1.12", "1.2"] as const,
          String(t.type.ratio),
          (v) => patch({ type: { ...t.type, ratio: Number(v) } }),
          { "1.12": "Quiet", "1.2": "Distinct" },
        )}
        {FORMS.map((k) => (
          <Scale
            key={k}
            label={title(k) + " body"}
            value={size(k)}
            min={16}
            max={20}
            step={1}
            suffix=" px"
            change={(textSize) =>
              change(
                { ...doc, form: { ...doc.form, [k]: { ...doc.form[k], textSize } } },
                {},
                "size-" + k,
              )
            }
          />
        ))}
      </>,
    ),
    group(
      "layout",
      "layout",
      "Layout & spacing",
      title(density(form)) + " · " + r.section.group,
      <>
        {FORMS.map((k) => (
          <ui.Stack key={k}>
            {pick(title(k) + " density", DENSITIES, density(k), (v) =>
              change({ ...doc, form: { ...doc.form, [k]: { ...doc.form[k], density: v } } }),
            )}
          </ui.Stack>
        ))}
        {pick(
          "Sections",
          ["inset", "bleed"] as const,
          r.section.group,
          (grouping) =>
            change({ ...doc, recipes: { ...r, section: { ...r.section, group: grouping } } }),
          { inset: "Inset", bleed: "Edge to edge" },
        )}
        {pick(
          "Dividers",
          ["text", "gutter", "none"] as const,
          r.row.separator,
          (separator) => change({ ...doc, recipes: { ...r, row: { ...r.row, separator } } }),
          { text: "At text", gutter: "Full", none: "None" },
        )}
      </>,
    ),
    group(
      "surfaces",
      "surface",
      "Surfaces",
      title(m.surfaces.sheet) + " · " + amount + "%",
      <>
        {pick("Elevation", ELEVATION_STYLES, t.elevation, (elevation) => patch({ elevation }))}
        {(["sheet", "popover"] as const).map((k) => (
          <ui.Stack key={k}>
            {pick(
              k === "sheet" ? "Bottom sheet" : "Popover",
              ["frost", "solid"] as const,
              m.surfaces[k],
              (v) => {
                change({ ...doc, material: { ...m, surfaces: { ...m.surfaces, [k]: v } } });
                show(k === "sheet" ? "Bottom sheet" : "Popover");
              },
              { frost: "Frosted", solid: "Solid" },
            )}
          </ui.Stack>
        ))}
        <Scale
          label={actions.frost}
          min={10}
          max={30}
          step={5}
          value={amount}
          suffix="%"
          change={(v) => frost({ opacity: 1 - v / 100 })}
        />
        <Scale
          label={actions.blur}
          min={8}
          max={24}
          step={8}
          value={m.frost.blur}
          suffix=" px"
          change={(blur) => frost({ blur })}
        />
        {parsed.ok &&
          MODES.map((k) => (
            <Scale
              key={k}
              label={title(k) + " dim"}
              min={0}
              max={70}
              step={1}
              value={Math.round(
                100 * resolveTheme(parsed.value.theme, k, form).tokens.scrimOpacity,
              )}
              suffix="%"
              change={(v) =>
                patch(
                  {
                    color: { ...t.color, scrimOpacity: { ...t.color.scrimOpacity, [k]: v / 100 } },
                  },
                  "dim-" + k,
                )
              }
            />
          ))}
        <ui.Text
          role="footnote"
          text={label(
            "Drag the sheet between floating and full width. Open the popover with Sort.",
          )}
        />
        <Tool title={actions.opaque} selected={opaque} onPress={() => solid(!opaque)} />
      </>,
    ),
    group(
      "motion",
      "pace",
      "Motion",
      title(t.duration),
      <>
        {pick("Pace", DURATION_SCALE_NAMES, t.duration, (duration) => {
          patch({ duration });
          animate();
        })}
        <Tool title={actions.replay} icon="replay" onPress={animate}>
          {actions.replay}
        </Tool>
        <Tool title={actions.half} selected={slow} onPress={() => delay(!slow)} />
        <Tool title={actions.reduce} selected={still} onPress={() => reduce(!still)} />
        <ui.Text
          role="footnote"
          text={label("Only the pace is saved. Half speed and reduced motion affect this preview.")}
        />
      </>,
    ),
  ];
  const inspectTool = (
    <Tool title={actions.inspect} icon="info" onPress={() => dialog("Inspect")} />
  );
  const active = groups.find((g) => g.key === (panel ?? "presets"));
  const mobileRail = active && (
    <ui.Stack gap={2}>
      <ui.Inline gap={1}>
        <ui.Field
          kind="select"
          label={label("Editor")}
          options={groups.map((g) => ({ value: g.key, label: label(g.name) }))}
          value={active.key}
          onChange={(v) => choose(groups.find((g) => g.key === v)?.key ?? "presets")}
        />
        {active.key !== "presets" && lockTool(active.key, active.name)}
        {inspectTool}
      </ui.Inline>
      {active.children}
    </ui.Stack>
  );
  function lockTool(key: ThemeSection, name: string) {
    const locked = locks.includes(key);
    return (
      <Tool
        icon={locked ? "lock" : "unlock"}
        title={(locked ? "Unlock " : "Lock ") + name}
        selected={locked}
        onPress={() => toggle(key)}
      />
    );
  }
  const rail = (
    <>
      {groups.map(({ key, name, summary, icon, children }) => (
        <RailSection
          key={key}
          title={name}
          icon={icon}
          summary={summary}
          active={panel === key}
          open={() => choose(panel === key ? null : key)}
          {...(key === "presets" ? {} : { locked: locks.includes(key), lock: () => toggle(key) })}
        >
          {children}
        </RailSection>
      ))}
      <Tool title={actions.inspect} icon="info" onPress={() => dialog("Inspect")}>
        {actions.inspectShort}
      </Tool>
    </>
  );
  const trip = (value: Theme, key: string, caption: string, small: boolean) => (
    <Trip
      key={key + replay}
      caption={caption}
      theme={value}
      ui={ui}
      mode={mode}
      form={small ? "phone" : form}
      scene={scene}
      show={show}
      slow={slow}
      still={still}
      opaque={opaque}
    />
  );
  const checks = (
    <ui.Stack gap={2}>
      {!parsed.ok && <ui.Text text={label(parsed.error.message)} />}
      {issues.map((v, i) => (
        <ui.Text key={i} text={issueLabel(v)} />
      ))}
      {!valid && (
        <ui.Button
          label={label(
            "Replace all settings with " + themePreset(current.preset ?? "sea-glass").label,
          )}
          onPress={() => {
            const preset = startProject(themePreset(current.preset ?? "sea-glass"));
            change({ ...preset.doc, label: doc.label.trim() || saved.doc.label }, preset);
            dialog(undefined);
          }}
        />
      )}
      {parsed.ok &&
        MODES.map((k) => {
          const resolved = resolveTheme(parsed.value.theme, k, form);
          const { color: c } = resolved.tokens;
          const lines = resolveChartLines(resolved);
          return (
            <ui.Card key={k} title={label(title(k))}>
              <ui.Text
                text={label(
                  "Text " +
                    contrastRatio(c.fg, c["bg-raised"]).toFixed(2) +
                    "∶1 · Button " +
                    contrastRatio(c["accent-ink"], c["accent-fill"]).toFixed(2) +
                    "∶1" +
                    (" · Weakest chart line " +
                      Math.min(...lines.map((v) => contrastRatio(v, c["bg-raised"]))).toFixed(2) +
                      "∶1"),
                )}
              />
            </ui.Card>
          );
        })}
      <ui.Text
        text={label(
          "Checks include both forms, text, controls, chart lines and simulated backdrops. Page and card colours may stay close.",
        )}
      />
    </ui.Stack>
  );
  // The file store requires the theme itself to keep its exact ID as the basename.
  const suffix = doc.label
    .normalize()
    .replace(/[^\p{L}\p{N}]+/gu, "-")
    .replace(/^-|-$/g, "");
  const stem =
    suffix && suffix !== doc.id ? doc.id + "-" + suffix.replace(/^(.{40}).+$/u, "$1") : doc.id;
  const exports = parsed.ok && (
    <ui.Stack gap={2}>
      <ui.Button
        label={label("Keel theme")}
        onPress={() => download(doc.id + ".json", parsed.value.theme)}
      />
      <ui.Text
        role="footnote"
        text={label(
          "Keep " +
            doc.id +
            ".json as the theme filename for Studio. The theme and Studio project include the current saved note. Chart colours and the agent brief omit it. No export includes revision history. Reopen the project from History to keep the preset, starting colour and section locks.",
        )}
      />
      <ui.Button
        label={label("Chart colours")}
        onPress={() =>
          download(stem + "-chart.json", {
            scheme: parsed.value.theme.chart?.scheme ?? "spaced",
            light: resolveChartLines(resolveTheme(parsed.value.theme, "light", form)),
            dark: resolveChartLines(resolveTheme(parsed.value.theme, "dark", form)),
            marks: CHART_MARKS,
          })
        }
      />
      <ui.Button
        label={label("Studio project")}
        onPress={() => download(stem + ".studio.json", projectFile(current))}
      />
      <ui.Button
        label={label("Agent brief")}
        onPress={() =>
          download(
            stem + "-brief.txt",
            "Use Keel UI and the theme skill with " +
              doc.id +
              ".json. Starting colour " +
              palette.seed +
              " (" +
              palette.accent +
              " accent, " +
              palette.ground +
              " ground). Preserve " +
              (locks.join(", ") || "the chosen design") +
              ". Keep backgrounds quiet. Use the chart colours with their markers and dashes. Verify both modes and forms, including reduced motion and solid surfaces.",
          )
        }
      />
    </ui.Stack>
  );
  const switchVersion = (
    <Tools name="Comparison">
      <Tool title={actions.saved} selected={!working} onPress={() => flip(false)} />
      <Tool title={actions.working} selected={working} onPress={() => flip(true)} />
    </Tools>
  );
  return (
    <>
      <Workbench
        title={actions.studio}
        name={doc.label}
        onUndo={() => step(undo)}
        onRedo={() => step(redo)}
        onEscape={() => (focus ? zoom(false) : pair(false))}
        mobileRail={mobileRail}
        expandPreview={{ label: actions.actual, open: () => zoom(true) }}
        comparison={({ duo }) => (
          <>
            {saveNotice}
            {compare && selected && (
              <ui.Inline gap={1} wrap>
                <ui.Field
                  kind="select"
                  label={label("Compare with")}
                  value={selected.value}
                  options={choices.map((c) => ({ value: c.value, label: label(c.name) }))}
                  onChange={(v) => {
                    select(v);
                    flip(false);
                  }}
                />
                {!duo && switchVersion}
                <Tool icon="x" title={actions.close} onPress={() => pair(false)} />
              </ui.Inline>
            )}
          </>
        )}
        rename={(v) => change({ ...doc, label: v }, {}, "name")}
        focus={focus}
        rail={rail}
        actions={
          <>
            <Tool title={actions.undo} icon="undo" disabled={!undo} onPress={() => step(undo)} />
            <Tool title={actions.redo} icon="redo" disabled={!redo} onPress={() => step(redo)} />
            <Tool
              title={actions.history}
              icon="history"
              onPress={() => {
                report("");
                dialog("History");
              }}
            >
              {actions.history}
            </Tool>
            <Tool title={actions.save} icon="save" disabled={saving || !valid} onPress={save}>
              {actions.save}
            </Tool>
            <Tool
              title={actions.export}
              icon="download"
              primary
              disabled={!valid}
              onPress={() => dialog("Export")}
            >
              {actions.export}
            </Tool>
          </>
        }
        toolbar={({ small, narrow }) => (
          <>
            <Tools name="Scene">
              {SCENES.map((k) => (
                <Tool key={k} title={k} selected={scene === k} onPress={() => show(k)} />
              ))}
            </Tools>
            {!small && (
              <Tools name="Form">
                {FORMS.map((k) => (
                  <Tool
                    key={k}
                    icon={k}
                    title={title(k)}
                    selected={form === k}
                    onPress={() => screen(k)}
                  />
                ))}
              </Tools>
            )}
            {narrow ? (
              <Tool
                title={title(otherMode)}
                icon={otherMode === "dark" ? "moon" : "sun"}
                onPress={() => light(otherMode)}
              />
            ) : (
              <Tools name="Mode">
                {MODES.map((k) => (
                  <Tool
                    key={k}
                    icon={k === "dark" ? "moon" : "sun"}
                    title={title(k)}
                    selected={mode === k}
                    onPress={() => light(k)}
                  />
                ))}
              </Tools>
            )}
            <Tool
              title={actions.compare}
              selected={compare}
              icon="compare"
              onPress={() => {
                if (!compare) {
                  flip(false);
                  select(
                    JSON.stringify(saved.doc) === JSON.stringify(doc)
                      ? (PRESET_IDS.find((id) => id !== current.preset) ?? "")
                      : "",
                  );
                }
                pair(!compare);
              }}
            >
              {actions.compareShort}
            </Tool>
          </>
        )}
        footer={({ small }) =>
          small && focus && compare ? (
            <>
              <Tool title={actions.back} primary onPress={() => zoom(false)} />
              {switchVersion}
            </>
          ) : (
            <>
              {small && (
                <Tool
                  title={focus ? actions.back : actions.enlarge}
                  primary
                  onPress={() => zoom(!focus)}
                />
              )}
              <Tool
                title={actions.checks}
                icon={valid ? "check" : "info"}
                onPress={() => dialog("Checks")}
              >
                {valid ? actions.passed : actions.issues}
              </Tool>
              <ui.Text
                role="caption"
                text={label(
                  status ||
                    (live
                      ? "Text " +
                        contrastRatio(live.color.fg, live.color["bg-raised"]).toFixed(1) +
                        "∶1" +
                        (small
                          ? ""
                          : " · Button " +
                            contrastRatio(
                              live.color["accent-ink"],
                              live.color["accent-fill"],
                            ).toFixed(1) +
                            "∶1")
                      : ""),
                )}
              />
              {scene !== "Trip" && (
                <Tool icon="replay" title={actions.preview} onPress={animate}>
                  {actions.replay}
                </Tool>
              )}
              {!small && (
                <Tool
                  icon="expand"
                  title={focus ? actions.exit : actions.focus}
                  onPress={() => zoom(!focus)}
                >
                  {focus ? actions.exit : actions.focus}
                </Tool>
              )}
            </>
          )
        }
      >
        {({ duo, small }) => (
          <>
            {compare &&
              previous?.ok &&
              (duo || !working) &&
              trip(previous.value.theme, "saved", duo ? (selected?.name ?? "Saved") : "", small)}
            {(!compare || duo || working) &&
              (parsed.ok
                ? trip(
                    parsed.value.theme,
                    "draft",
                    duo && compare ? "Working · " + doc.label : "",
                    small,
                  )
                : checks)}
          </>
        )}
      </Workbench>
      {modal && (
        <Inspector title={modal} close={() => dialog(undefined)}>
          <ui.Stack gap={3}>
            {modal === "Inspect" ? (
              inspect
            ) : modal === "Checks" ? (
              checks
            ) : modal === "Export" ? (
              exports
            ) : (
              <>
                <ImportFile
                  load={(raw) => {
                    const project = readProject(raw, doc.id);
                    if (project) {
                      change(project.doc, project);
                      dialog(undefined);
                    } else report("Invalid project. No changes made.");
                  }}
                />
                {message && <ui.Text text={label(message)} />}
                {history(
                  () => {
                    dialog(undefined);
                    flip(true);
                  },
                  (record) => {
                    select("version-" + (versions.length - versions.indexOf(record)));
                    flip(false);
                    pair(true);
                    dialog(undefined);
                  },
                )}
              </>
            )}
          </ui.Stack>
        </Inspector>
      )}
    </>
  );
}
