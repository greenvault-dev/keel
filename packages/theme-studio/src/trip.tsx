import type { Label } from "@keel-kit/copy";
import { type Theme, themeSet } from "@keel-kit/theme";
import type { Mode } from "@keel-kit/tokens";
import type { Form, UiRegistry } from "@keel-kit/ui-contracts";
import { memoryPreferenceStore } from "@keel-kit/ui-contracts/testing/preference-store";
import type { WebUi } from "@keel-kit/ui-web";
import {
  Coast,
  LineSample,
  MapSample,
  SampleFrame,
  SamplePage,
  SamplePair,
  SampleRow,
  SymbolIcon,
  Tool,
} from "@keel-kit/ui-web/catalog";
import { type JSX, useMemo, useState } from "react";

const label = (data: string): Label => ({ data });
export const SCENES = ["Trip", "Bottom sheet", "Popover"] as const;
export type Scene = (typeof SCENES)[number];
type TripProps = {
  caption?: string;
  ui: WebUi<UiRegistry>;
  theme: Theme;
  scene: Scene;
  show: (v: Scene) => void;
  mode: Mode;
  form: Form;
  slow: boolean;
  still: boolean;
  opaque: boolean;
};
export function Trip(p: TripProps): JSX.Element {
  const { ui, theme, mode, form, slow, still, opaque } = p;
  const preferences = useMemo(
    () => memoryPreferenceStore({ theme: theme.id, mode }),
    [theme.id, mode],
  );
  const themes = useMemo(() => themeSet(theme), [theme]);
  const preview = useMemo(() => ({ slow, still, opaque }), [slow, still, opaque]);
  return (
    <SampleFrame caption={p.caption} phone={form === "phone"}>
      <ui.UiProvider scoped preview={preview} preferences={preferences} themes={themes} form={form}>
        <Logbook {...p} />
      </ui.UiProvider>
    </SampleFrame>
  );
}
function Logbook({ ui, scene, show, theme }: TripProps) {
  const [, anchor] = ui.useAnchor(),
    [, route] = ui.useAnchor();
  const [bookmarked, mark] = useState(false),
    [reverse, sort] = useState(false),
    [large, expand] = useState(false);
  const stops = [
    ["North Pier", "08:10"],
    ["Long Cove", "09:02"],
  ] as const;
  const close = () => show("Trip");
  const list = (
    <ui.Stack gap={1}>
      {(reverse ? stops.toReversed() : stops).map(([name, time], index) => (
        <SampleRow key={name} last={index === stops.length - 1}>
          <SymbolIcon name={name === "Long Cove" ? "waves" : "compass"} />
          <ui.Text text={label(name)} />
          <ui.Text role="footnote" text={label(time)} />
        </SampleRow>
      ))}
    </ui.Stack>
  );
  return (
    <>
      {scene === "Trip" ? (
        <SamplePage
          header={
            <>
              <ui.Inline>
                <SymbolIcon name="waves" />
                <ui.Text role="headline" text={label("Logbook")} />
              </ui.Inline>
              <Tool
                icon="bookmark"
                title={bookmarked ? "Remove bookmark" : "Add bookmark"}
                selected={bookmarked}
                onPress={() => mark(!bookmarked)}
              />
            </>
          }
          art={<Coast hue={theme.tokens.color.accent.hue} />}
          card={
            <>
              <ui.Text role="footnote" text={label("Saturday, 12 June")} />
              <ui.Text role="title1" text={label("Long Cove")} />
              <ui.Text
                text={label("Follow the headland to a quiet anchorage just beyond the lighthouse.")}
              />
              <ui.Inline>
                <SymbolIcon name="compass" />
                <ui.Text role="footnote" text={label("3.8 nm")} />
                <SymbolIcon name="clock" />
                <ui.Text role="footnote" text={label("52 min")} />
              </ui.Inline>
              <ui.Button
                anchor={route}
                label={label("View route →")}
                onPress={() => {
                  expand(false);
                  show("Bottom sheet");
                }}
              />
            </>
          }
          plot={
            <>
              <SamplePair>
                <ui.Text role="headline" text={label("Wind speed")} />
                <ui.Text role="footnote" text={label("Knots")} />
              </SamplePair>
              <LineSample
                names={["North Pier", "West Bay", "East Reef"]}
                data={[
                  [9, 11, 14, 16, 14, 15, 18],
                  [16, 14, 11, 10, 12, 16, 14],
                  [12, 10, 8, 12, 17, 13, 9],
                ]}
              />
              <ui.Text role="footnote" text={label("08:00 – 14:00 · sample data")} />
            </>
          }
          list={
            <ui.Stack gap={1}>
              <SamplePair>
                <ui.Text role="headline" text={label("Stops")} />
                <ui.Button
                  variant="quiet"
                  anchor={anchor}
                  label={label("Sort ⌄")}
                  onPress={() => show("Popover")}
                />
              </SamplePair>
              <ui.Card>{list}</ui.Card>
            </ui.Stack>
          }
        />
      ) : (
        <MapSample
          header={
            <>
              <ui.Text
                role="title2"
                text={label(scene === "Popover" ? "Saved routes" : "Long Cove")}
              />
              {scene === "Popover" ? (
                <ui.Button label={label("Sort")} anchor={anchor} onPress={close} />
              ) : (
                <ui.Button label={label("Close route")} variant="quiet" onPress={close} />
              )}
            </>
          }
        >
          {scene === "Popover" ? (
            <>
              {list}
              <ui.Button variant="secondary" label={label("Back to trip")} onPress={close} />
            </>
          ) : null}
        </MapSample>
      )}
      <ui.Popover
        label={label("Sort stops")}
        anchor={anchor}
        placement="below"
        align="end"
        open={scene === "Popover"}
        onDismiss={close}
      >
        <ui.Stack gap={1}>
          <ui.Text role="headline" text={label("Sort stops")} />
          {["Earliest first", "Latest first"].map((item, i) => (
            <ui.Button
              variant={reverse === !!i ? "tinted" : "quiet"}
              key={item}
              label={label((reverse === !!i ? "◉  " : "○  ") + item)}
              onPress={() => {
                sort(!!i);
                close();
              }}
            />
          ))}
        </ui.Stack>
      </ui.Popover>
      <ui.Sheet
        kind="modal"
        title={label("Long Cove")}
        source={route}
        open={scene === "Bottom sheet"}
        detents={["medium", "large"]}
        size={large ? "large" : "medium"}
        onDetent={(d) => expand(d === "large")}
        initialFocus="first"
        onDismiss={close}
      >
        <ui.Stack gap={2}>
          <ui.Inline>
            <ui.Button
              label={label(large ? "Collapse" : "Expand")}
              onPress={() => expand(!large)}
            />
            <ui.Button variant="quiet" label={label("Done")} onPress={close} />
          </ui.Inline>
          {list}
          {large && (
            <>
              <Coast hue={theme.tokens.color.accent.hue} />
              <ui.Text text={label("From North Pier, follow the headland to Long Cove.")} />
            </>
          )}
        </ui.Stack>
      </ui.Sheet>
    </>
  );
}
