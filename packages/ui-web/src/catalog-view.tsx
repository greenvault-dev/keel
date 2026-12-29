import { CopyProvider } from "@keel-kit/copy/react";
import type { ThemeSet } from "@keel-kit/theme";
import { MODES, type Mode } from "@keel-kit/tokens";
import { FORMS, type Form, PRIMITIVE_IDS, uiCopy } from "@keel-kit/ui-contracts";
import { SAMPLE_REGISTRY, SPECIMENS } from "@keel-kit/ui-contracts/specimens";
import { memoryPreferenceStore } from "@keel-kit/ui-contracts/testing/preference-store";
import { type JSX, useMemo, useState } from "react";
import { createUi } from "./components.tsx";
import { SpecimenPlayer } from "./player.tsx";
export const CATALOG_PATH = "/catalog";
export interface CatalogProps {
  themes: ThemeSet<string>;
  form?: Form;
  mode?: Mode;
  initial?: string;
  scoped?: boolean;
  /** The embedding surface already supplies theme, mode and form controls. */
  embedded?: boolean;
}
const ui = createUi(SAMPLE_REGISTRY);
export function Catalog(p: CatalogProps): JSX.Element {
  const [form, changeForm] = useState<Form>(p.form ?? "desktop"),
    [mode, changeMode] = useState<Mode>(p.mode ?? "light"),
    [theme, changeTheme] = useState(p.themes.themes[0]?.id ?? ""),
    [name, select] = useState(p.initial ?? SPECIMENS[0]?.name);
  const s = SPECIMENS.find((x) => x.name === name);
  const store = useMemo(() => memoryPreferenceStore({ theme, mode }), [theme, mode]);
  return (
    <CopyProvider namespaces={[uiCopy]} defaultLocale="en">
      <ui.UiProvider scoped={p.scoped ?? false} themes={p.themes} form={form} preferences={store}>
        <ui.Inset space={4}>
          <ui.Stack gap={4}>
            <ui.Text role="title1" text={{ data: "Component catalogue" }} />
            {!p.embedded && (
              <ui.Inline wrap>
                <ui.Field
                  kind="select"
                  label={{ data: "Theme" }}
                  options={p.themes.themes.map((t) => ({ value: t.id, label: { data: t.label } }))}
                  value={theme}
                  onChange={changeTheme}
                />
                <ui.Segmented
                  label={{ data: "Mode" }}
                  options={MODES.map((value) => ({ value, label: { data: value } }))}
                  value={mode}
                  onChange={(v) => changeMode(v === "dark" ? "dark" : "light")}
                />
                <ui.Segmented
                  label={{ data: "Form" }}
                  options={FORMS.map((value) => ({ value, label: { data: value } }))}
                  value={form}
                  onChange={(v) => changeForm(v === "phone" ? "phone" : "desktop")}
                />
              </ui.Inline>
            )}
            <ui.Field
              kind="select"
              label={{ data: "Specimen" }}
              value={name ?? ""}
              options={SPECIMENS.map((x) => ({ value: x.name, label: { data: x.name } }))}
              onChange={select}
            />
            {s?.how && <ui.Text text={{ data: s.how }} />}
            {s && (
              <div className="ui-preview" key={name} data-form={form}>
                <SpecimenPlayer sample={s} />
              </div>
            )}
            <ui.Grid columns="fit" minColumn={160}>
              {PRIMITIVE_IDS.map((id) => (
                <ui.Button
                  key={id}
                  variant="secondary"
                  label={{ data: id }}
                  onPress={() => select(SPECIMENS.find((x) => x.id === id)?.name)}
                />
              ))}
            </ui.Grid>
          </ui.Stack>
        </ui.Inset>
      </ui.UiProvider>
    </CopyProvider>
  );
}
