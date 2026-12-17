import { memo, useLayoutEffect, useRef } from "react";
import { AccessibilityInfo, Platform, Pressable, Text, View } from "react-native";
import Swipeable, { type SwipeableMethods } from "react-native-gesture-handler/ReanimatedSwipeable";
import { ReduceMotion } from "react-native-reanimated";
import { Action, Icon, useAppearance } from "./controls";
import { type Message, passage } from "./conversation";

const mono = Platform.select({ ios: "Menlo", default: "monospace" });

// The fixture's Markdown subset. Unfinished runs stay readable during streaming.
function Body({ value }: { value: string }) {
  const { colors: c, space, radius, text } = useAppearance();
  const code = {
    fontFamily: mono,
    fontSize: text.mono.fontSize,
    lineHeight: text.mono.lineHeight,
    color: c.fg,
    backgroundColor: c["bg-inset"],
  };
  return (
    <>
      {value.split(/(```[^\n]*\n[\s\S]*?```)/g).map((part, i) => {
        if (!part.trim()) return null;
        if (part.startsWith("```") && part.endsWith("```")) {
          return (
            <Text
              key={i}
              style={[
                code,
                {
                  padding: space[3],
                  marginTop: space[2],
                  borderRadius: radius.field,
                  overflow: "hidden",
                },
              ]}
            >
              {part.slice(part.indexOf("\n") + 1, -3).trimEnd()}
            </Text>
          );
        }
        return (
          <Text
            key={i}
            style={{ fontSize: text.body.fontSize, lineHeight: text.body.lineHeight, color: c.fg }}
          >
            {part
              .trim()
              .split(/(\*\*[^*]+\*\*|`[^`]+`)/g)
              .map((run, j) => {
                if (run.startsWith("**") && run.endsWith("**"))
                  return (
                    <Text key={j} style={{ fontWeight: "700" }}>
                      {run.slice(2, -2)}
                    </Text>
                  );
                if (run.startsWith("`") && run.endsWith("`"))
                  return (
                    <Text key={j} style={code}>
                      {run.slice(1, -1)}
                    </Text>
                  );
                return run;
              })}
          </Text>
        );
      })}
    </>
  );
}

function plain(value: string) {
  return value.replace(/\*\*|```text|`/g, "").trim();
}

export function Quote({ message }: { message: Message }) {
  const { colors: c, space, text } = useAppearance();
  return (
    <View
      style={{
        flexShrink: 1,
        borderLeftWidth: space[1],
        borderLeftColor: c.accent,
        paddingLeft: space[2],
        marginVertical: space[1],
      }}
    >
      <Text
        numberOfLines={1}
        style={{ color: c.accent, fontSize: text.label.fontSize, fontWeight: "600" }}
      >
        Reply to {message.author} #{message.id}
      </Text>
      <Text numberOfLines={1} style={{ color: c["fg-muted"], fontSize: text.footnote.fontSize }}>
        {plain(message.text).replace(/\s+/g, " ") || "Writing…"}
      </Text>
    </View>
  );
}

interface RowProps {
  quote?: Message;
  reply?: (id: number) => void;
  message: Message;
  saved: boolean;
  streaming: boolean;
  toggle: (id: number) => void;
}

export const MessageRow = memo(function MessageRow({
  message,
  quote,
  reply,
  saved,
  streaming,
  toggle,
}: RowProps) {
  const { colors: c, space, radius, text, reduced, status } = useAppearance();
  const { author, id } = message;
  const replyLabel = "Reply to " + author + " #" + id;
  const mine = author === "You";
  const action = saved ? passage.actions.unsave : passage.actions.save;
  const swipe = useRef<SwipeableMethods>(null);
  useLayoutEffect(() => {
    // This view can be recycled for another message during a gesture.
    if (swipe.current) swipe.current.reset();
  }, [id]);

  function changeSaved() {
    swipe.current?.close();
    toggle(id);
    AccessibilityInfo.announceForAccessibility(action.outcome);
  }

  return (
    <Swipeable
      ref={swipe}
      overshootRight={false}
      onSwipeableOpen={changeSaved}
      animationOptions={{ reduceMotion: reduced ? ReduceMotion.Always : ReduceMotion.System }}
      renderRightActions={() => (
        <View
          accessibilityElementsHidden
          importantForAccessibility="no-hide-descendants"
          style={{
            justifyContent: "center",
            alignItems: "center",
            paddingHorizontal: space[5],
            backgroundColor: c["accent-soft"],
            gap: space[1],
          }}
        >
          <Icon name={saved ? "saved" : "save"} color={c.accent} />
          <Text style={{ fontSize: text.label.fontSize, color: c.accent }}>{action.label}</Text>
        </View>
      )}
    >
      <View
        style={{
          backgroundColor: c.bg,
          paddingHorizontal: space[4],
          paddingVertical: space[2],
          flexDirection: mine ? "row-reverse" : "row",
          alignItems: "center",
        }}
      >
        <Pressable
          onPress={changeSaved}
          accessibilityRole="button"
          accessibilityLabel={`${author}, message ${id}, ${plain(message.text)}${quote ? ", in reply to " + quote.author + ", " + plain(quote.text) : ""}${saved ? ", saved" : ""}`}
          accessibilityHint={`${action.label} this message`}
          accessibilityActions={[
            { name: "bookmark", label: action.label },
            ...(reply ? [{ name: "reply", label: replyLabel }] : []),
          ]}
          onAccessibilityAction={({ nativeEvent }) => {
            if (nativeEvent.actionName === "bookmark") changeSaved();
            if (nativeEvent.actionName === "reply") reply?.(id);
          }}
          style={({ pressed }) => ({
            flexShrink: 1,
            paddingHorizontal: space[4],
            paddingVertical: space[3],
            borderRadius: radius.card,
            borderBottomLeftRadius: mine ? radius.card : radius.inline,
            borderBottomRightRadius: mine ? radius.inline : radius.card,
            backgroundColor: pressed ? c.selection : mine ? c["accent-soft"] : c["bg-raised"],
            borderWidth: 1,
            borderColor: saved ? c.accent : mine ? c["accent-soft"] : c.line,
          })}
        >
          <View
            style={{
              flexDirection: "row",
              flexWrap: "wrap",
              alignItems: "center",
              gap: space[2],
              marginBottom: space[1],
            }}
          >
            <Text
              style={{
                fontWeight: "600",
                fontSize: text.label.fontSize,
                color: mine ? c.accent : status.neutral.fg,
              }}
            >
              {author}
            </Text>
            <Text
              style={{
                color: c["fg-muted"],
                fontSize: text.caption.fontSize,
                fontVariant: ["tabular-nums"],
              }}
            >
              #{id}
            </Text>
            {streaming && (
              <Text style={{ color: c.accent, fontSize: text.caption.fontSize }}>Writing…</Text>
            )}
            {saved && <Icon name="saved" color={c.accent} size={16} />}
          </View>
          {quote && <Quote message={quote} />}
          <Body value={message.text} />
        </Pressable>
        {reply && <Action icon="quote" label={replyLabel} iconOnly onPress={() => reply(id)} />}
      </View>
    </Swipeable>
  );
});
