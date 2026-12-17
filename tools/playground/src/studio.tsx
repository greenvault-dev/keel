import { PRESET_IDS, themePreset } from "@keel-kit/theme/authoring";
import { ThemeStudio } from "@keel-kit/theme-studio";
import { memoryThemeStore } from "@keel-kit/theme-studio/testing/theme-store";
import { SAMPLE_REGISTRY } from "@keel-kit/ui-contracts/specimens";
import { label, ui } from "./ui.tsx";

const store = memoryThemeStore(PRESET_IDS.map(themePreset));
export function Studio() {
  return (
    <>
      <ThemeStudio
        registry={SAMPLE_REGISTRY}
        store={store}
        saveNotice={label(
          "Save version keeps history in this tab until reload. Export a Studio project to keep the current theme, palette and locks without its history.",
        )}
        frames={[
          {
            id: "route",
            label: label("Route overview"),
            render: () => <ui.Stat label={label("Distance")} value={label("12 km")} />,
          },
        ]}
      />
      <p>
        <a href="#packages/theme-studio">Mount Studio in your app</a> or open the{" "}
        <a href="#playground/button">component playground</a>.
      </p>
    </>
  );
}
