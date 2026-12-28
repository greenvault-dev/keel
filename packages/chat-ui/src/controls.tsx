import { IMAGE_MEDIA_TYPES } from "@keel-kit/agent-contract";
import { chatModes, imagePart } from "@keel-kit/chat-state";
import { orderThreads, type ThreadSummary } from "@keel-kit/chat-state/threads";
import { useLabel } from "@keel-kit/copy/react";
import { createReloadHolds } from "@keel-kit/installable";
import { useReloadHold } from "@keel-kit/installable/react";
import type { DroppedFile } from "@keel-kit/ui-contracts";
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { createModePicker } from "./modes.tsx";
import { imageSource, useChat, word } from "./shared.ts";
import type { ChatRegistry, ChatUi, ChatUiOptions, ThreadProps } from "./types.ts";

export function createControls<R extends ChatRegistry>({
  ui,
  holds = createReloadHolds(),
}: ChatUiOptions<R>): Pick<ChatUi<R>, "Composer" | "ModePicker" | "ThreadList"> {
  const ModePicker = createModePicker({ ui });
  const Composer: ChatUi<R>["Composer"] = ({
    store,
    placeholder,
    images,
    sendKey,
    slot,
    attachComposer,
    onFocusChange,
    modes,
    controls,
  }) => {
    const state = useChat(store),
      { mode, draft, busy, key } = state;
    const choosable = modes !== false && chatModes(state, modes) !== undefined;
    const [reading, read] = useState(false),
      [error, fail] = useState(false),
      [focused, setFocused] = useState(false);
    const focus = useRef<(() => void) | null>(null);
    const attachments = draft.attachments ?? [];
    useReloadHold(
      holds,
      mode === "live" && (busy || !!draft.text || !!attachments.length || reading),
      "chat:" + key,
    );
    useLayoutEffect(
      () =>
        mode === "live"
          ? attachComposer?.({
              focus(prefill) {
                if (prefill !== undefined)
                  store.setDraft({ ...store.getState().draft, text: prefill });
                focus.current?.();
              },
            })
          : undefined,
      [attachComposer, store, mode],
    );
    useEffect(
      () => (focused ? slot?.hold("composer:" + key, "default") : undefined),
      [slot, focused, key],
    );
    async function attach(files: readonly DroppedFile[]) {
      read(true);
      fail(false);
      try {
        const parts = await Promise.all(
          files.map(async (file) =>
            imagePart(file.type, new Uint8Array(await file.blob.arrayBuffer())),
          ),
        );
        const current = store.getState().draft;
        store.setDraft({
          ...current,
          attachments: [...(current.attachments ?? []), ...parts.filter((p) => p !== undefined)],
        });
        fail(parts.includes(undefined));
      } catch {
        fail(true);
      } finally {
        read(false);
      }
    }
    if (mode === "read-only") return null;
    return (
      <>
        {(images || attachments.length > 0) && (
          <ui.Inset space={2}>
            <ui.Inline wrap>
              {images && (
                <ui.FileDrop
                  label={word("attach")}
                  multiple
                  accept={IMAGE_MEDIA_TYPES}
                  busy={reading}
                  {...(error && { error: word("imageError") })}
                  onFiles={(files) => void attach(files)}
                />
              )}
              {attachments.map((part, i) => (
                <ui.Inline key={i}>
                  <ui.Image src={imageSource(part)} width={48} height={48} alt={word("image")} />
                  <ui.Button
                    variant="quiet"
                    label={word("remove")}
                    onPress={() =>
                      store.setDraft({
                        ...draft,
                        attachments: attachments.filter((_, index) => index !== i),
                      })
                    }
                  />
                </ui.Inline>
              ))}
            </ui.Inline>
          </ui.Inset>
        )}
        <ui.Composer
          label={word("draft")}
          placeholder={placeholder}
          value={draft.text}
          hasAttachments={!!attachments.length}
          controls={
            (choosable || controls) && (
              <>
                {choosable && <ModePicker store={store} {...modes} />}
                {controls}
              </>
            )
          }
          focusRef={(fn) => {
            focus.current = fn;
          }}
          onFocusChange={(active) => {
            setFocused(active);
            onFocusChange?.(active);
          }}
          sendKey={sendKey ?? "return"}
          state={reading ? "deciding" : busy ? "working" : draft.text ? "typing" : "idle"}
          sendLabel={word("send")}
          stopLabel={word("interrupt")}
          onChange={(text) => store.setDraft({ ...draft, text })}
          onSend={() => void store.send()}
          onStop={() => void store.interrupt()}
        />
      </>
    );
  };
  const Thread = ({
    row,
    selected,
    onRename,
    onRemove,
    onSelect,
  }: ThreadProps & { row: ThreadSummary }) => {
    const { Row } = ui;
    const labels = useLabel();
    const [action, set] = useState<"rename" | "remove">(),
      [title, change] = useState("");
    const rename = () => {
      change(labels.text(row.title));
      set("rename");
    };
    function save() {
      if (title.trim()) {
        onRename?.(row.key, title.trim());
        set(undefined);
      }
    }
    const offered: ("rename" | "remove")[] = [];
    if (onRename) offered.push("rename");
    if (onRemove) offered.push("remove");
    return (
      <ui.Stack>
        <Row
          kind="thread"
          title={row.title}
          current={row.key === selected}
          unseen={row.unseen > 0}
          facts={[{ type: "time", at: row.updatedAt }]}
          trail={row.unseen ? { type: "badge", count: row.unseen } : { type: "none" }}
          offered={offered}
          onAction={(a) => {
            if (a === "rename") rename();
            else if (a === "remove") set("remove");
          }}
          onOpen={() => onSelect(row.key)}
        />
        {action === "rename" && (
          <ui.Field
            focusOnMount
            label={word("rename")}
            value={title}
            onChange={change}
            onSubmit={save}
          />
        )}
        {offered.length > 0 && (
          <ui.Inline wrap>
            {action === undefined ? (
              <>
                {onRename && <ui.Button variant="quiet" label={word("rename")} onPress={rename} />}
                {onRemove && (
                  <ui.Button variant="quiet" label={word("remove")} onPress={() => set("remove")} />
                )}
              </>
            ) : (
              <>
                <ui.Button variant="quiet" label={word("cancel")} onPress={() => set(undefined)} />
                {action === "rename" ? (
                  <ui.Button label={word("save")} disabled={!title.trim()} onPress={save} />
                ) : (
                  <ui.Button
                    variant="danger"
                    label={word("confirm")}
                    onPress={() => {
                      set(undefined);
                      onRemove?.(row.key);
                    }}
                  />
                )}
              </>
            )}
          </ui.Inline>
        )}
      </ui.Stack>
    );
  };
  const ThreadList = (props: ThreadProps) => {
    const { List } = ui;
    const { source } = props,
      subscribe = useCallback((cb: () => void) => source.subscribe(cb), [source]),
      snapshot = () => source.threads(),
      rows = useSyncExternalStore(subscribe, snapshot, snapshot);
    return (
      <List label={word("threads")}>
        {orderThreads(rows).map((row) => (
          <Thread key={row.key} {...props} row={row} />
        ))}
      </List>
    );
  };
  return { Composer, ModePicker, ThreadList };
}
