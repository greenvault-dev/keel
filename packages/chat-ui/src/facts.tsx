import type { ToolDescription, ToolFact } from "@keel-kit/chat-state";
import type { Label } from "@keel-kit/copy";
import { useLabel } from "@keel-kit/copy/react";
import type { UiRegistry } from "@keel-kit/ui-contracts";
import { type JSX, type ReactNode, useState } from "react";
import { data, word } from "./shared.ts";
import type { ChatUiOptions } from "./types.ts";

/** What fits beside its label on one or two lines. */
const SHORT = 60;
/** What reads as a sentence. Anything longer gets a box that scrolls by itself. */
const PROSE = 400;
/** How many facts stand on a card before the rest folds under More. */
const AT_ONCE = 4;

export interface FactsProps {
  description: ToolDescription;
  /** Leaves nothing folded: the row of a step was opened for this, and a risky action must be seen whole. */
  whole?: boolean;
  /** Names the tool also when the app has given it words. */
  named?: boolean;
}

/** Everything a step was called with, apart from what its name says. */
function allFacts({ facts, more, described, tool }: ToolDescription, named?: boolean) {
  const own: ToolFact[] =
    named || !described ? [{ label: word("toolName"), value: data(tool) }] : [];
  return { facts, rest: [...own, ...more] };
}
/** Whether there is anything to show, so that a row without it cannot be opened. */
export function hasFacts(description: ToolDescription): boolean {
  const { facts, rest } = allFacts(description);
  return facts.length + rest.length > 0;
}

export function createFacts<R extends UiRegistry>({
  ui,
}: Pick<ChatUiOptions<R>, "ui">): (p: FactsProps) => JSX.Element {
  function List({ facts }: { facts: readonly ToolFact[] }) {
    const { text } = useLabel();
    const { Stack, KeyValue, Code, Text } = ui;
    const parts: ReactNode[] = [];
    let pairs: { key: Label; value: Label }[] = [];
    function close() {
      if (pairs.length) parts.push(<KeyValue key={parts.length} items={pairs} />);
      pairs = [];
    }
    for (const { label, value, was } of facts) {
      const said = (was ? text(was) + " → " : "") + text(value);
      if (said.length <= SHORT && !said.includes("\n")) {
        pairs.push({ key: label, value: data(said) });
        continue;
      }
      close();
      parts.push(
        <Stack key={parts.length} gap={1}>
          <Text role="caption" text={label} />
          {was || (said.length <= PROSE && !said.includes("\n")) ? (
            <Text role="label" text={data(said)} />
          ) : (
            <Code label={label} code={data(said)} wrap />
          )}
        </Stack>,
      );
    }
    close();
    return <>{parts}</>;
  }
  return function Facts({ description, whole = false, named = false }) {
    const { Stack, Card } = ui;
    const { text } = useLabel();
    const [folded, fold] = useState(true);
    const { facts, rest } = allFacts(description, named);
    const fits = (fact: ToolFact) =>
      !!fact.was || (text(fact.value).length <= SHORT && !text(fact.value).includes("\n"));
    const first = whole ? [] : facts.filter(fits).slice(0, AT_ONCE);
    const later = whole
      ? [...rest, ...facts]
      : [...facts.filter((f) => !first.includes(f)), ...rest];
    return (
      <Stack gap={2}>
        {first.length > 0 && <List facts={first} />}
        {whole ? (
          <List facts={later} />
        ) : (
          later.length > 0 && (
            <Card variant="plain" title={word("more")} foldable folded={folded} onToggle={fold}>
              <List facts={later} />
            </Card>
          )
        )}
      </Stack>
    );
  };
}
