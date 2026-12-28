import type { ToolFormat } from "@keel-kit/chat-state";
import { createChatUi } from "@keel-kit/chat-ui";
import { webFrames } from "@keel-kit/ui-web";
import { label, ui } from "./ui.tsx";

function Plain({ text }: { text: string }) {
  return <ui.Text text={label(text)} />;
}
/** The guide's chat binding: one person, one assistant, plain text. */
export function createGuideChat(toolFormats: readonly ToolFormat[]) {
  return createChatUi({
    ui,
    scheduler: webFrames,
    speakerFor: (a) => (a.role === "person" ? "person" : "assistant"),
    chainCollapse: { afterSteps: 2 },
    content: { Code: Plain, Markdown: Plain },
    toolFormats,
  });
}
