import type { ChatRow, ChatStore } from "@keel-kit/chat-state";
import { stateWord } from "@keel-kit/chat-state/threads";
import { useLabel } from "@keel-kit/copy/react";
import type { UiRegistry } from "@keel-kit/ui-contracts";
import type { JSX } from "react";
import { createOutcomes } from "./outcomes.ts";
import { word } from "./shared.ts";
import type { ChatUiOptions, LimitAction } from "./types.ts";

export type EndedRow = Extract<ChatRow, { kind: "turn" }> & {
  ending: "stopped" | "interrupted" | "limit";
};
/** Whether an answer ended in a way that leaves something to do. A failed one says what went wrong instead. */
export function leftOff(row: Extract<ChatRow, { kind: "turn" }>): row is EndedRow {
  return row.ending !== undefined && row.ending !== "failed";
}
export interface EndingProps {
  row: EndedRow;
  store: ChatStore;
  limitAction?: LimitAction | undefined;
}

/** The end of an answer that did not get to finish: its word, and at the last answer the way to go on. */
export function createEnding<R extends UiRegistry>({
  ui,
}: Pick<ChatUiOptions<R>, "ui">): (p: EndingProps) => JSX.Element {
  const usePlaceState = createOutcomes();
  return function Ending({ row, store, limitAction }) {
    const { text } = useLabel();
    const { key, mode } = store.getState();
    const { busy, failure, press } = usePlaceState(JSON.stringify([key, row.key]), "");
    // A message that could not be sent says so itself, with its own way to try again.
    const go = () => void store.continue(text(word("continue")));
    const limit = row.ending === "limit";
    const offered = mode === "live" && row.continues && (!limit || limitAction);
    async function raise() {
      const reason = await limitAction?.run();
      if (!reason) go();
      return reason;
    }
    return (
      // A card keeps the keyboard's place when the button in it goes.
      <ui.Card variant="plain">
        <ui.Divider />
        <ui.Inline gap={3} spread steady>
          <ui.Inline gap={2} wrap>
            <ui.LiveRegion text={stateWord(row.ending)} />
            {failure && <ui.LiveRegion live="alert" text={failure} />}
          </ui.Inline>
          {offered && (
            <ui.Button
              size="sm"
              variant="secondary"
              label={(limit && limitAction?.label) || word("continue")}
              busy={busy !== undefined}
              onPress={limit ? () => press({ id: "limit", run: raise }) : go}
            />
          )}
        </ui.Inline>
      </ui.Card>
    );
  };
}
