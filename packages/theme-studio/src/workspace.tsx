import type { Label } from "@keel-kit/copy";
import { parseTheme, resolveTheme, type Theme, type ThemeDocument } from "@keel-kit/theme";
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
} from "@keel-kit/tokens";
import { FORMS, type Form, type UiRegistry } from "@keel-kit/ui-contracts";
import type { WebUi } from "@keel-kit/ui-web";
import {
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
import { type JSX, type ReactNode, useState } from "react";
import { download, type Project, readProject, startProject } from "./project.ts";
import { SCENES, type Scene, Trip } from "./trip.tsx";

const label = (data: string): Label => ({ data });
const title = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
type Panel = "presets" | ThemeSection;
type Modal = "History" | "Export" | "Checks" | "Inspect";
interface Props {
  ui: WebUi<UiRegistry>;
  doc: ThemeDocument;
  saved: ThemeDocument;
  set: (doc: ThemeDocument) => void;
  save: () => void;
  saving: boolean;
  status: string;
  history: ReactNode;
  inspect: ReactNode;
}
export function Workspace({
  ui,
  doc,
  saved,
  set,
  save,
  saving,
  status,
  history,
  inspect,
}: Props): JSX.Element {
  const [panel, open] = useState<Panel | null>("presets"),
    [modal, dialog] = useState<Modal>(),
    [message, report] = useState("");
  const [past, back] = useState<Project[]>([]),
    [future, forward] = useState<Project[]>([]);
  const [settings, configure] = useState(() => startProject(doc));
  const current = { ...settings, doc };
  const { locks, palette } = current;
  const [mode, light] = useState<(typeof MODES)[number]>("light"),
    [form, screen] = useState<Form>(() => (window.innerWidth < 820 ? "phone" : "desktop")),
    [scene, show] = useState<Scene>("Trip");
  const [still, reduce] = useState(false),
    [slow, delay] = useState(false),
    [opaque, solid] = useState(false),
    [focus, zoom] = useState(false),
    [compare, pair] = useState(false),
    [replay, play] = useState(0);
  const { tokens: t, recipes: r, material: m } = doc;
  const parsed = parseTheme(doc, "lenient"),
    previous = parseTheme(saved, "lenient");
  const theme = parsed.ok ? parsed.value.theme : undefined;
  const issues = parsed.ok ? parsed.value.issues : [];
  const valid = !!theme && !issues.length;
  const live = theme ? resolveTheme(theme, mode, form).tokens : undefined;
  function load(next: Project) {
    configure(next);
    set(next.doc);
    report("");
  }
  function change(next: ThemeDocument, extras: Partial<Omit<Project, "doc">> = {}) {
    back([...past.slice(-79), current]);
    forward([]);
    load({ ...current, ...extras, doc: next });
  }
  function undo() {
    const p = past.at(-1);
    if (p) {
      back(past.slice(0, -1));
      forward([current, ...future]);
      load(p);
    }
  }
  function redo() {
    const f = future[0];
    if (f) {
      forward(future.slice(1));
      back([...past, current]);
      load(f);
    }
  }
  function patch(edit: Partial<typeof t>) {
    change({ ...doc, tokens: { ...t, ...edit } });
  }
  function paint(edit: Partial<PaletteSeed>) {
    const options = { ...palette, ...edit };
    change(colourTheme(doc, options), { palette: options });
  }
  function group(key: Panel, icon: SymbolName, name: string, summary: string, children: ReactNode) {
    return (
      <RailSection
        title={name}
        icon={icon}
        active={panel === key}
        summary={summary}
        open={() => open(panel === key ? null : key)}
        {...(key === "presets"
          ? {}
          : {
              locked: locks.includes(key),
              lock: () =>
                change(doc, {
                  locks: locks.includes(key) ? locks.filter((s) => s !== key) : [...locks, key],
                }),
            })}
      >
        {children}
      </RailSection>
    );
  }
  function pick<T extends string>(
    name: string,
    keys: readonly T[],
    value: string,
    select: (x: T) => void,
  ) {
    return (
      <ui.Stack gap={1}>
        <ui.Text role="label" text={label(name)} />
        <Tools name={name}>
          {keys.map((k) => (
            <Tool key={k} title={title(k)} selected={k === value} onPress={() => select(k)} />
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
    change({ ...doc, material: { ...m, frost: { ...m.frost, ...edit } } });
  const amount = Math.round((1 - m.frost.opacity) * 100);
  const presets = PRESET_IDS.map((id) => {
    const p = themePreset(id);
    return {
      label: p.label,
      hue: p.tokens.color.accent.hue,
      selected: p.tokens.color.accent.hue === t.color.accent.hue,
      pick: () => {
        const next = applyPreset(doc, id, locks);
        change(
          {
            ...next,
            label: PRESET_IDS.some((i) => themePreset(i).label === doc.label) ? p.label : doc.label,
          },
          { palette: locks.includes("colours") ? palette : startProject(p).palette },
        );
      },
    };
  });
  const rail = (
    <>
      {group(
        "presets",
        "presets",
        "Presets",
        "",
        <>
          <PaletteCards items={presets} />
          <Tool title="Create from colour" icon="wand" onPress={() => open("colours")}>
            Create from colour
          </Tool>
          <ui.Text
            role="footnote"
            text={label("Lock a section to keep its settings when you switch presets.")}
          />
        </>,
      )}
      {group(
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
          {pick("Accent", ACCENTS, palette.accent, (accent) => paint({ accent }))}
          {pick("Background", GROUNDS, palette.ground, (ground) => paint({ ground }))}
          {pick("Chart lines", CHART_SCHEMES, doc.chart?.scheme ?? "", (scheme) =>
            change({ ...doc, chart: themeChart(doc, scheme) }),
          )}
          <ui.Text
            role="footnote"
            text={label("Quiet backgrounds. Chart lines use distinct colours, marks and dashes.")}
          />
        </>,
      )}
      {group(
        "shape",
        "shape",
        "Shape",
        title(corner),
        <>
          {pick("Corners", CORNERS, corner, (v) => patch({ shape: cornerProfile(v) }))}
          {pick(
            "Buttons",
            ["match", "pill"],
            r.button.shape === "rounded" ? "match" : "pill",
            (v) =>
              change({
                ...doc,
                recipes: {
                  ...r,
                  button: { ...r.button, shape: v === "pill" ? "capsule" : "rounded" },
                },
              }),
          )}
        </>,
      )}
      {group(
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
          {pick("Type scale", ["1.12", "1.2"], String(t.type.ratio), (v) =>
            patch({ type: { ...t.type, ratio: Number(v) } }),
          )}
          {FORMS.map((k) => (
            <Scale
              key={k}
              label={title(k)}
              value={size(k)}
              min={16}
              max={20}
              step={1}
              suffix=" px"
              change={(textSize) =>
                change({ ...doc, form: { ...doc.form, [k]: { ...doc.form[k], textSize } } })
              }
            />
          ))}
        </>,
      )}
      {group(
        "layout",
        "layout",
        "Layout & spacing",
        title(density(form)) + " · " + r.section.group,
        <>
          {FORMS.map((k) => (
            <ui.Stack key={k}>
              {pick(title(k), DENSITIES, density(k), (v) =>
                change({ ...doc, form: { ...doc.form, [k]: { ...doc.form[k], density: v } } }),
              )}
            </ui.Stack>
          ))}
          {pick("Groups", ["inset", "bleed"] as const, r.section.group, (grouping) =>
            change({ ...doc, recipes: { ...r, section: { ...r.section, group: grouping } } }),
          )}
          {pick("Separators", ["text", "gutter", "none"] as const, r.row.separator, (separator) =>
            change({ ...doc, recipes: { ...r, row: { ...r.row, separator } } }),
          )}
        </>,
      )}
      {group(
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
              )}
            </ui.Stack>
          ))}
          <Scale
            label="See-through"
            min={10}
            max={30}
            step={5}
            value={amount}
            suffix="%"
            change={(v) => frost({ opacity: 1 - v / 100 })}
          />
          <Scale
            label="Blur"
            min={8}
            max={24}
            step={8}
            value={m.frost.blur}
            suffix=" px"
            change={(blur) => frost({ blur })}
          />
          {theme &&
            MODES.map((k) => (
              <Scale
                key={k}
                label={title(k) + " dim"}
                min={0}
                max={70}
                step={1}
                value={Math.round(100 * resolveTheme(theme, k, form).tokens.scrimOpacity)}
                suffix="%"
                change={(v) =>
                  patch({
                    color: { ...t.color, scrimOpacity: { ...t.color.scrimOpacity, [k]: v / 100 } },
                  })
                }
              />
            ))}
          <Tool title="Reduce transparency" selected={opaque} onPress={() => solid(!opaque)} />
        </>,
      )}
      {group(
        "motion",
        "pace",
        "Motion",
        title(t.duration),
        <>
          {pick("Pace", DURATION_SCALE_NAMES, t.duration, (duration) => patch({ duration }))}
          <Tool
            title="Replay"
            icon="replay"
            onPress={() => {
              if (scene === "Trip") show("Bottom sheet");
              play(replay + 1);
            }}
          >
            Replay
          </Tool>
          <Tool title="Slow preview" selected={slow} onPress={() => delay(!slow)} />
          <Tool title="Reduce motion" selected={still} onPress={() => reduce(!still)} />
        </>,
      )}
      <Tool
        title="Inspect tokens, specimens and frames"
        icon="info"
        onPress={() => dialog("Inspect")}
      >
        Inspect theme
      </Tool>
    </>
  );
  const trip = (value: Theme, key: string) => (
    <Trip
      key={key + replay}
      theme={value}
      ui={ui}
      mode={mode}
      form={form}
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
        <ui.Text key={i} text={label([v.mode, v.form, v.message].join(" "))} />
      ))}
      {!valid && (
        <ui.Button
          label={label("Restore last saved settings")}
          onPress={() => change(saved, { palette: startProject(saved).palette })}
        />
      )}
      {theme &&
        MODES.map((k) => {
          const { color: c } = resolveTheme(theme, k, form).tokens;
          const lines = theme.chart?.[k];
          return (
            <ui.Card key={k} title={label(title(k))}>
              <ui.Text
                text={label(
                  "Text " +
                    contrastRatio(c.fg, c["bg-raised"]).toFixed(2) +
                    "∶1 · Button " +
                    contrastRatio(c["accent-ink"], c["accent-fill"]).toFixed(2) +
                    "∶1" +
                    (lines
                      ? " · Weakest chart line " +
                        Math.min(...lines.map((v) => contrastRatio(v, c["bg-raised"]))).toFixed(2) +
                        "∶1"
                      : ""),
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
  const exports = (
    <ui.Stack gap={2}>
      <ui.Button label={label("Keel theme")} onPress={() => download(doc.id + ".json", doc)} />
      {doc.chart && (
        <ui.Button
          label={label("Chart colours")}
          onPress={() => download(doc.id + "-chart.json", { ...doc.chart, marks: CHART_MARKS })}
        />
      )}
      <ui.Button
        label={label("Studio project")}
        onPress={() => download(doc.id + ".studio.json", { format: "keel-studio-1", ...current })}
      />
      <ui.Button
        label={label("Agent brief")}
        onPress={() =>
          download(
            doc.id + "-brief.txt",
            "Use the Keel theme skill with " +
              doc.id +
              ".json. Preserve " +
              (locks.join(", ") || "the chosen design") +
              ". Keep backgrounds quiet. Use the chart colours with their markers and dashes. Verify both modes and forms, including reduced motion and solid surfaces.",
          )
        }
      />
    </ui.Stack>
  );
  return (
    <>
      <Workbench
        title="Theme Studio"
        name={doc.label}
        rename={(v) => change({ ...doc, label: v })}
        focus={focus}
        rail={rail}
        actions={
          <>
            <Tool title="Undo" icon="undo" disabled={!past.length} onPress={undo} />
            <Tool title="Redo" icon="redo" disabled={!future.length} onPress={redo} />
            <Tool title="History" icon="history" onPress={() => dialog("History")}>
              History
            </Tool>
            <Tool title="Save version" icon="save" disabled={saving || !valid} onPress={save}>
              Save version
            </Tool>
            <Tool
              title="Export"
              icon="download"
              primary
              disabled={!valid}
              onPress={() => dialog("Export")}
            >
              Export
            </Tool>
          </>
        }
        toolbar={
          <>
            <Tools name="Scene">
              {SCENES.map((k) => (
                <Tool key={k} title={k} selected={scene === k} onPress={() => show(k)} />
              ))}
            </Tools>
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
            <Tool
              title="Compare with saved version"
              selected={compare}
              icon="compare"
              onPress={() => pair(!compare)}
            >
              Compare
            </Tool>
          </>
        }
        footer={
          <>
            <Tool title="Checks" icon={valid ? "check" : "info"} onPress={() => dialog("Checks")}>
              {valid ? "Checks passed" : "Check issues"}
            </Tool>
            <ui.Text
              role="caption"
              text={label(
                message ||
                  status ||
                  (live
                    ? "Text " +
                      contrastRatio(live.color.fg, live.color["bg-raised"]).toFixed(1) +
                      "∶1"
                    : ""),
              )}
            />
            <Tool icon="expand" title={focus ? "Exit focus" : "Focus"} onPress={() => zoom(!focus)}>
              {focus ? "Exit focus" : "Focus"}
            </Tool>
          </>
        }
      >
        {compare && previous.ok && trip(previous.value.theme, "saved")}
        {theme ? trip(theme, "draft") : checks}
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
                {history}
              </>
            )}
          </ui.Stack>
        </Inspector>
      )}
    </>
  );
}
