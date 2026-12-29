import { useState } from "react";
import { Action, label, ui } from "./ui.tsx";

const views = [
  { id: "list", label: label("List"), hint: label("One line for each trip") },
  { id: "map", label: label("Map"), hint: label("Every landing at its place") },
];
/** A menu with groups, one with choices, tags, and settings in a dialog. */
export function Controls() {
  const [view, choose] = useState("list"),
    [open, show] = useState(false),
    [units, measure] = useState("km"),
    [tides, follow] = useState(true),
    [done, say] = useState("Nothing chosen yet");
  const command = (id: string, name: string) => ({
    id,
    label: label(name),
    run: () => say(name),
  });
  return (
    <ui.Stack gap={3}>
      <ui.Menu
        label={label("Trip actions")}
        items={[
          { ...command("copy", "Copy"), icon: "copy", section: "clipboard", shortcut: "Mod+C" },
          { ...command("undo", "Undo"), icon: "undo", section: "history", shortcut: "Mod+Z" },
          { ...command("remove", "Delete trip"), icon: "delete", section: "remove", danger: true },
        ]}
      >
        <ui.Inline gap={2}>
          <ui.Text role="label" text={label("East lagoon")} />
          <ui.Tag label={label("Planned")} tone="info" />
          <ui.Tag label={label("Checked")} tone="success" />
          <ui.Tag label={label("Trips")} color={{ series: 1 }} />
        </ui.Inline>
      </ui.Menu>
      <ui.LiveRegion text={label(done)} />
      <ui.Inline gap={2} wrap>
        <ui.Menu
          label={label("View")}
          trigger={{
            label: views.find((v) => v.id === view)?.label ?? label("View"),
          }}
          value={view}
          items={views}
          onSelect={choose}
        />
        <Action onPress={() => show(true)}>Settings</Action>
      </ui.Inline>
      <ui.Sheet
        kind="modal"
        title={label("Trip settings")}
        open={open}
        initialFocus="first"
        onDismiss={() => show(false)}
        actions={
          <Action primary onPress={() => show(false)}>
            Done
          </Action>
        }
      >
        <ui.Section label={label("Display")}>
          <ui.Segmented
            labelled
            size="sm"
            label={label("Distance")}
            value={units}
            options={[
              { value: "km", label: label("km") },
              { value: "nm", label: label("Nautical miles") },
            ]}
            onChange={measure}
          />
          <ui.Switch label={label("Show tides")} checked={tides} onChange={follow} />
        </ui.Section>
      </ui.Sheet>
    </ui.Stack>
  );
}
