import { type ToolFormat, toolFormat } from "@keel-kit/chat-state";
import { type ChatUiOptions, createChatUi } from "@keel-kit/chat-ui";
import { webFrames } from "@keel-kit/ui-web";
import { type GuideRegistry, label, ui } from "./ui.tsx";

function Plain({ text }: { text: string }) {
  return <ui.Text text={label(text)} />;
}
/** What the chat calls a tool of an app: four sentences, made from its input. */
export function toolWords<K extends string>(
  server: string,
  name: string,
  fields: Record<K, (value: string) => boolean>,
  words: (
    v: Readonly<Record<K, string>>,
  ) => readonly [activity: string, permission: string, running: string, outcome: string],
  family: ToolFormat["family"] = "mcp",
): ToolFormat {
  return toolFormat({
    server,
    name: "mcp__" + server + "__" + name,
    family,
    fields,
    phrase(values) {
      const [activity, permission, running, outcome] = words(values);
      return {
        activity: label(activity),
        permission: label(permission),
        running: label(running),
        outcome: label(outcome),
      };
    },
  });
}
/** The guide's chat binding: one person, one assistant, plain text. */
export function createGuideChat(
  toolFormats: readonly ToolFormat[],
  products: NonNullable<ChatUiOptions<GuideRegistry>["products"]> = {},
) {
  return createChatUi({
    ui,
    scheduler: webFrames,
    speakerFor: (a) => (a.role === "person" ? "person" : "assistant"),
    chainCollapse: { afterSteps: 2 },
    content: { Code: Plain, Markdown: Plain },
    toolFormats,
    products,
  });
}
