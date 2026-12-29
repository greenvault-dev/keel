import type { Label } from "@keel-kit/copy";
import type { ActionOf, UiRegistry } from "@keel-kit/ui-contracts";
import {
  type Context,
  createContext,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useSyncExternalStore,
} from "react";
import { data, word } from "./shared.ts";
import type { ChatSurface } from "./surfaces.ts";
import type { ChatUi, ChatUiOptions, ResultAction, ResultRowProps } from "./types.ts";

/** The chat and the kind of product a row belongs to. Two chats may use the same key. */
export const ResultScope: Context<string> = createContext("");
/** What came of a row's actions, for as long as the app says the same about it. */
interface Outcome {
  /** What the app said. An action that still runs belongs to the row whatever the app says meanwhile. */
  words?: string;
  busy?: string;
  failure?: Label;
  done?: Label | undefined;
}

export function createResultRow<R extends UiRegistry>({
  ui,
}: Pick<ChatUiOptions<R>, "ui">): ChatUi<R>["ResultRow"] {
  // Kept outside the rows, because a row that scrolls away is unmounted.
  const outcomes = new Map<string, Outcome>(),
    listeners = new Set<() => void>();
  function put(id: string, outcome: Outcome) {
    outcomes.set(id, outcome);
    for (const cb of listeners) cb();
  }
  function subscribe(cb: () => void) {
    listeners.add(cb);
    return () => listeners.delete(cb);
  }
  async function run(id: string, said: { readonly current: string }, action: ResultAction<R>) {
    const before = said.current;
    put(id, { busy: action.id });
    let failure: Label | void;
    try {
      failure = await action.run();
    } catch {
      failure = word("actionFailed");
    }
    // The words the app has put there while the action ran say what came of it. A failure still needs its reason.
    put(id, failure ? { words: said.current, failure } : { words: before, done: action.done });
  }
  return function ResultRow({
    id: own,
    title,
    line,
    icon,
    actions = [],
    kind,
    onPoint,
  }: ResultRowProps<R>) {
    const { Row, Button, Icon, Menu } = ui;
    const id = JSON.stringify([useContext(ResultScope), own]);
    const words = JSON.stringify([title, line, actions.map((a) => [a.id, a.label])]);
    const latest = useRef(words);
    latest.current = words;
    const snapshot = useCallback(() => outcomes.get(id), [id]);
    const kept = useSyncExternalStore(subscribe, snapshot, snapshot);
    const { busy, failure, done }: Outcome =
      kept && (kept.busy !== undefined || kept.words === words) ? kept : {};
    useEffect(() => {
      // The app can come back to earlier words, such as after a redo. What came of the row before is over then.
      if (kept?.words !== undefined && kept.words !== words) outcomes.delete(id);
    }, [kept, words, id]);
    const offered = done ? [] : actions;
    const press = (action: ResultAction<R>) => {
      if (outcomes.get(id)?.busy === undefined) void run(id, latest, action);
    };
    const said = done ?? line;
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
            {icon !== undefined && (
              <ui.Inline steady>
                <Icon icon={icon} size="sm" />
              </ui.Inline>
            )}
            {/* The actions stand at the end, or under the words where these need the room. */}
            <ui.Inline gap={3} align="start" spread steady>
              <ui.Text role="label" text={title}>
                <ui.LiveRegion text={(!failure && said) || data("")} />
                {failure && <ui.LiveRegion live="alert" text={failure} />}
              </ui.Text>
              {offered.some((action) => !action.menuOnly) && (
                <ui.Inline gap={3}>
                  {offered.map(
                    (action) =>
                      !action.menuOnly && (
                        <Button
                          key={action.id}
                          size="sm"
                          variant="link"
                          label={action.label}
                          busy={busy === action.id}
                          disabled={busy !== undefined && busy !== action.id}
                          onPress={() => press(action)}
                        />
                      ),
                  )}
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
              {...(icon !== undefined && { lead: { type: "icon", icon } })}
              facts={(failure ?? said) ? [{ type: "text", text: failure ?? said ?? data("") }] : []}
              loading={busy !== undefined}
              offered={[...swipes.keys()]}
              {...(main && { onOpen: () => press(main) })}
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
