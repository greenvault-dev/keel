import { chatModes } from "@keel-kit/chat-state";
import { useLabel } from "@keel-kit/copy/react";
import type { UiRegistry } from "@keel-kit/ui-contracts";
import { useRef, useState } from "react";
import { data, useChat, word } from "./shared.ts";
import type { ChatSurface } from "./surfaces.ts";
import type { ChatUi, ChatUiOptions } from "./types.ts";

export function createModePicker<R extends UiRegistry>({
  ui,
}: Pick<ChatUiOptions<R>, "ui">): ChatUi<R>["ModePicker"] {
  return function ModePicker({ store, ...options }) {
    const state = useChat(store),
      control = chatModes(state, options),
      labels = useLabel(),
      latest = useRef(0);
    const [failure, fail] = useState<{ current: string; sends: number | undefined }>();
    if (!control || state.mode === "read-only") return null;
    const { current, pending = current, openQuestion, modes } = control;
    const chosen = modes.find((m) => m.id === pending)?.name ?? data(pending);
    // The session took the change, but its engine keeps the old mode until the answer ends.
    const waits = pending !== current && state.transcript.pendingSettings?.mode === pending;
    async function choose(mode: string) {
      const attempt = ++latest.current;
      fail(undefined);
      if (mode === pending) return;
      const result = await store.configure({ mode });
      // Only the last choice speaks: an older failure says nothing about the mode shown now.
      if (attempt === latest.current && !(result.ok && result.value.status === "ok"))
        fail({ current, sends: store.getState().localSendCount });
    }
    const failed = failure?.current === current && failure.sends === state.localSendCount;
    // After a failed change an earlier one can still be waiting, so the line may have more than one thing to say.
    const status = [
      failed && word("modeError"),
      waits && word("modeNext"),
      openQuestion && word("modeQuestion"),
    ]
      .flatMap((message) => (message ? [labels.text(message)] : []))
      .join(" · ");
    return (
      <>
        <ui.Menu
          surface={"mode" satisfies ChatSurface}
          label={word("mode")}
          trigger={{
            label: chosen,
            name: word("modeNow", { name: labels.text(chosen) }),
            placement: "above",
          }}
          value={pending}
          items={modes.map((m) => ({ id: m.id, label: m.name, ...(m.hint && { hint: m.hint }) }))}
          onSelect={(id) => void choose(id)}
        />
        <ui.LiveRegion text={data(status)} />
      </>
    );
  };
}
