import type { ActionOf, UiRegistry } from "@keel-kit/ui-contracts";
import { type Context, createContext, useContext } from "react";
import { createOutcomes } from "./outcomes.ts";
import { data, word } from "./shared.ts";
import type { ChatSurface } from "./surfaces.ts";
import type { ChatUi, ChatUiOptions, ResultAction, ResultRowProps } from "./types.ts";

/** The chat and the kind of product a row belongs to. Two chats may use the same key. */
export const ResultScope: Context<string> = createContext("");
export function createResultRow<R extends UiRegistry>({
  ui,
}: Pick<ChatUiOptions<R>, "ui">): ChatUi<R>["ResultRow"] {
  const usePlaceState = createOutcomes();
  return function ResultRow({
    id: own,
    title,
    line,
    calls = false,
    icon,
    actions = [],
    kind,
    onOpen,
    onPoint,
  }: ResultRowProps<R>) {
    const { Row, Button, Icon, Menu } = ui;
    const id = JSON.stringify([useContext(ResultScope), own]);
    const key = JSON.stringify([title, line, actions.map((a) => [a.id, a.label])]);
    const { busy, failure, done, press } = usePlaceState(id, key);
    const offered = done ? [] : actions;
    const said = done ?? line;
    const buttons = offered.filter((action) => !action.menuOnly);
    // Under a title the line leaves the room beside it to the buttons. A reason is always there to be read.
    const under = onOpen !== undefined && {
      calls: calls && !done,
      ...(buttons.length > 0 && { short: true }),
    };
    const words = (
      <>
        <ui.LiveRegion {...under} text={(!failure && said) || data("")} />
        {failure && <ui.LiveRegion live="alert" text={failure} />}
      </>
    );
    const sign = icon !== undefined && <Icon icon={icon} size="sm" />;
    // As a row it has no buttons, so a press on it does the first thing it offers.
    const main = offered.find((action) => !action.menuOnly && action.swipe === undefined);
    const swipes = new Map<ActionOf<R>, ResultAction<R>>();
    for (const action of offered) if (action.swipe !== undefined) swipes.set(action.swipe, action);
    return (
      <Menu
        surface={"result" satisfies ChatSurface}
        label={word("resultActions")}
        more={
          kind !== undefined ? "on-demand" : offered.some((a) => a.menuOnly) ? "always" : "none"
        }
        items={offered.map((action) => ({
          id: action.id,
          label: action.label,
          ...(action.icon !== undefined && { icon: action.icon }),
          disabled: busy !== undefined,
          run: () => press(action),
        }))}
        {...(onPoint && { onPoint })}
      >
        {kind === undefined ? (
          <ui.Inline gap={2} align="start">
            {sign && !onOpen && <ui.Inline steady>{sign}</ui.Inline>}
            {/* The actions stand at the end, or under the words where these need the room. */}
            <ui.Inline gap={3} align={onOpen ? "center" : "start"} spread steady>
              {onOpen ? (
                <ui.Inline gap={2} align="start">
                  {sign}
                  <ui.Grid columns={1} gap={0}>
                    <Button size="sm" variant="link" label={title} onPress={onOpen} />
                    {words}
                  </ui.Grid>
                </ui.Inline>
              ) : (
                <ui.Text role="label" text={title}>
                  {words}
                </ui.Text>
              )}
              {buttons.length > 0 && (
                <ui.Inline gap={3}>
                  {buttons.map((action) => (
                    <Button
                      key={action.id}
                      size="sm"
                      variant="link"
                      label={action.label}
                      busy={busy === action.id}
                      disabled={busy !== undefined && busy !== action.id}
                      onPress={() => press(action)}
                    />
                  ))}
                </ui.Inline>
              )}
            </ui.Inline>
          </ui.Inline>
        ) : (
          <>
            <ui.LiveRegion hidden text={failure ?? done ?? data("")} />
            <Row
              kind={kind}
              title={title}
              {...(icon !== undefined && {
                lead: calls ? { type: "tile", icon, tone: "accent" } : { type: "icon", icon },
              })}
              facts={(failure ?? said) ? [{ type: "text", text: failure ?? said ?? data("") }] : []}
              loading={busy !== undefined}
              offered={[...swipes.keys()]}
              {...((onOpen || main) && { onOpen: () => (onOpen ? onOpen() : main && press(main)) })}
              onAction={(a) => {
                const action = swipes.get(a);
                if (action) press(action);
              }}
            />
          </>
        )}
      </Menu>
    );
  };
}
