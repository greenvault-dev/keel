import { DarkTheme, DefaultTheme, NavigationContainer } from "@react-navigation/native";
import { createNativeStackNavigator } from "@react-navigation/native-stack";
import { FlashList, type FlashListRef } from "@shopify/flash-list";
import { registerRootComponent } from "expo";
import { useEffect, useMemo, useRef, useState } from "react";
import {
  AccessibilityInfo,
  Keyboard,
  type NativeScrollEvent,
  type NativeSyntheticEvent,
  Platform,
  ScrollView,
  StatusBar,
  StyleSheet,
  Switch,
  Text,
  TextInput,
  useColorScheme,
  View,
} from "react-native";
import { GestureHandlerRootView } from "react-native-gesture-handler";
import {
  KeyboardProvider,
  useKeyboardState,
  useReanimatedKeyboardAnimation,
} from "react-native-keyboard-controller";
import Animated, { useAnimatedStyle } from "react-native-reanimated";
import { SafeAreaProvider, useSafeAreaInsets } from "react-native-safe-area-context";
import { Action, Appearance, Icon, useAppearance } from "./controls";
import { type Message, passage, useConversation } from "./conversation";
import { MessageRow, Quote } from "./MessageRow";

const { actions, approval } = passage;
const Stack = createNativeStackNavigator<{
  Crew: { source: number } | undefined;
  Calendar: undefined;
  Settings: undefined;
}>();
type Conversation = ReturnType<typeof useConversation>;

function Composer({
  send,
  selected,
  jump,
  cancel,
}: {
  send: (text: string) => void;
  selected?: Message;
  jump: (id: number) => void;
  cancel: () => void;
}) {
  const { themeKeyboard, colors: c, space, radius, text, size } = useAppearance();
  const input = useRef<TextInput>(null);
  const targetId = selected?.id;
  useEffect(() => {
    if (targetId !== undefined) input.current?.focus();
  }, [targetId]);
  const [draft, setDraft] = useState("");
  const bottom = useSafeAreaInsets().bottom;
  const keyboard = useKeyboardState((state) => state.isVisible);
  // A hardware Enter can dispatch both key events before the cleared value renders.
  const submitted = useRef(false);
  function submit() {
    if (submitted.current || !draft.trim()) return;
    submitted.current = true;
    send(draft.trim());
    setDraft("");
  }
  return (
    <View
      style={{
        backgroundColor: c["bg-raised"],
        borderTopColor: c.line,
        borderTopWidth: StyleSheet.hairlineWidth,
      }}
    >
      {selected && (
        <View
          style={{
            flexDirection: "row",
            alignItems: "center",
            justifyContent: "space-between",
            paddingHorizontal: space[3],
            paddingTop: space[2],
          }}
        >
          <Quote message={selected} jump={jump} />
          <Action icon="close" iconOnly label="Cancel reply" onPress={cancel} />
        </View>
      )}
      <View
        style={{
          flexDirection: "row",
          alignItems: "center",
          paddingHorizontal: space[3],
          gap: space[1],
          paddingTop: space[1],
          paddingBottom: keyboard ? space[1] : Math.max(bottom, space[2]),
        }}
      >
        <TextInput
          ref={input}
          value={draft}
          onChangeText={(value) => {
            submitted.current = false;
            setDraft(value);
          }}
          placeholder="Message the crew"
          placeholderTextColor={c["fg-muted"]}
          keyboardAppearance={themeKeyboard}
          accessibilityLabel="Message the crew"
          returnKeyType="send"
          submitBehavior="submit"
          onSubmitEditing={submit}
          enablesReturnKeyAutomatically
          multiline
          style={{
            flex: 1,
            borderRadius: radius.card,
            backgroundColor: c["bg-inset"],
            paddingHorizontal: space[4],
            minHeight: size.controlMd,
            maxHeight: text.body.lineHeight * 4 + space[4],
            paddingVertical: space[2],
            color: c.fg,
            fontSize: text.body.fontSize,
          }}
        />
        <Action
          label={actions.send.label}
          icon="send"
          iconOnly
          variant="solid"
          disabled={!draft.trim()}
          onPress={submit}
        />
      </View>
    </View>
  );
}

function Transcript({ chat, target }: { chat: Conversation; target?: { source: number } }) {
  const { colors: c, space, reduced } = useAppearance();
  const list = useRef<FlashListRef<Message>>(null);
  const [reading, setReading] = useState(false);
  const [unread, setUnread] = useState(false);
  const live = chat.streamId !== null;
  const { height } = useReanimatedKeyboardAnimation();
  const keyboardInset = useAnimatedStyle(() => ({ paddingBottom: Math.max(0, -height.value) }));
  // A change in content or viewport height can look like a scroll away from
  // the newest row. Only a reader gesture should switch to a history anchor.
  const following = useRef(true);
  function settle({ nativeEvent: event }: NativeSyntheticEvent<NativeScrollEvent>) {
    const gap = event.contentSize.height - event.layoutMeasurement.height - event.contentOffset.y;
    following.current = gap <= StyleSheet.hairlineWidth;
    setReading(!following.current);
    if (following.current) setUnread(false);
  }
  function followLayout() {
    if (!following.current) return;
    requestAnimationFrame(() => {
      if (following.current) list.current?.getNativeScrollRef()?.scrollToEnd({ animated: false });
    });
  }
  function jump(id: number) {
    const source = chat.byId(id);
    if (!source) return;
    following.current = false;
    setReading(true);
    list.current?.scrollToItem({ item: source, animated: !reduced, viewPosition: 0.5 });
  }
  useEffect(() => {
    if (target) jump(target.source);
  }, [target]);
  function latest() {
    following.current = true;
    setReading(false);
    setUnread(false);
    list.current?.scrollToEnd({ animated: !reduced });
  }
  return (
    <Animated.View style={[{ flex: 1 }, keyboardInset]}>
      <View
        style={{
          flexDirection: "row",
          flexWrap: "wrap",
          justifyContent: "space-evenly",
          backgroundColor: c["bg-raised"],
          borderBottomWidth: StyleSheet.hairlineWidth,
          borderColor: c.line,
        }}
      >
        <Action icon="history" label={actions.older.label} onPress={chat.older} />
        <Action
          icon="reply"
          label={live ? "Writing…" : actions.stream.label}
          disabled={live}
          onPress={() => {
            if (reading) setUnread(true);
            chat.stream();
          }}
        />
      </View>
      <View style={{ flex: 1 }}>
        <FlashList
          ref={list}
          data={chat.messages}
          keyExtractor={(row) => String(row.id)}
          contentContainerStyle={{ paddingVertical: space[2] }}
          keyboardDismissMode={Platform.OS === "ios" ? "interactive" : "on-drag"}
          keyboardShouldPersistTaps="handled"
          maintainVisibleContentPosition={{ startRenderingFromBottom: true }}
          onScrollBeginDrag={() => {
            following.current = false;
          }}
          onScrollEndDrag={settle}
          onMomentumScrollEnd={settle}
          onContentSizeChange={followLayout}
          onLayout={followLayout}
          onLoad={({ elapsedTimeInMs }) => {
            if (__DEV__) console.info("Transcript drawn (ms)", elapsedTimeInMs);
          }}
          renderItem={({ item }) => (
            <MessageRow
              message={item}
              jump={jump}
              reply={chat.selectReply}
              quote={chat.byId(item.replyTo)}
              saved={chat.saved.has(item.id)}
              streaming={item.id === chat.streamId}
              toggle={chat.toggle}
            />
          )}
        />
        {reading && (
          <View style={{ paddingVertical: space[1], alignSelf: "center" }}>
            <Action
              icon="down"
              variant="solid"
              label={unread ? "New reply" : "Latest"}
              onPress={latest}
            />
          </View>
        )}
      </View>
      <Composer
        jump={jump}
        selected={chat.selected}
        cancel={() => chat.selectReply(undefined)}
        send={(value) => {
          chat.send(value);
          requestAnimationFrame(latest);
        }}
      />
    </Animated.View>
  );
}

function Calendar({ chat, close }: { chat: Conversation; close: () => void }) {
  const { colors: c, space, text } = useAppearance();
  return (
    <ScrollView contentContainerStyle={{ padding: space[6], gap: space[3] }}>
      <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between" }}>
        <Icon name="calendar" color={c.accent} size={32} />
        <Action icon="close" label="Close" iconOnly onPress={close} />
      </View>
      <Text
        accessibilityRole="header"
        style={{ fontWeight: "600", fontSize: text.title1.fontSize, color: c.fg }}
      >
        {approval.title}
      </Text>
      <Text
        style={{
          fontSize: text.body.fontSize,
          lineHeight: text.body.lineHeight,
          color: c["fg-muted"],
        }}
      >
        {approval.detail}
      </Text>
      {chat.decision ? (
        <Text
          accessibilityLiveRegion="polite"
          style={{ fontWeight: "600", color: c.accent, fontSize: text.headline.fontSize }}
        >
          {actions[chat.decision].outcome}
        </Text>
      ) : (
        <View style={{ flexDirection: "row", flexWrap: "wrap", gap: space[4] }}>
          {(["approve", "decline"] as const).map((choice) => (
            <Action
              key={choice}
              label={actions[choice].label}
              variant={choice === "approve" ? "solid" : "soft"}
              onPress={() => {
                chat.decide(choice);
                AccessibilityInfo.announceForAccessibility(actions[choice].outcome);
              }}
            />
          ))}
        </View>
      )}
    </ScrollView>
  );
}

interface Preference {
  disabled?: boolean;
  label: string;
  value: boolean;
  update: (value: boolean) => void;
}

function Settings({
  chat,
  options,
  jump,
}: {
  chat: Conversation;
  options: Preference[];
  jump: (id: number) => void;
}) {
  const { colors: c, space, text, size } = useAppearance();
  return (
    <FlashList
      data={chat.messages.filter((row) => chat.saved.has(row.id))}
      keyExtractor={(row) => String(row.id)}
      ListHeaderComponent={
        <View style={{ padding: space[4], gap: space[2] }}>
          {options.map(({ label, value, update, disabled }) => (
            <View
              key={label}
              style={{
                flexDirection: "row",
                alignItems: "center",
                minHeight: size.row,
                justifyContent: "space-between",
              }}
            >
              <Text style={{ fontSize: text.body.fontSize, color: c.fg, flexShrink: 1 }}>
                {label}
              </Text>
              <Switch
                disabled={disabled}
                accessibilityLabel={label}
                value={value}
                onValueChange={update}
              />
            </View>
          ))}
          <Text
            accessibilityRole="header"
            style={{
              marginTop: space[5],
              fontSize: text.title3.fontSize,
              fontWeight: "600",
              color: c.fg,
            }}
          >
            Saved messages · {chat.saved.size}
          </Text>
          <Text style={{ color: c["fg-muted"], fontSize: text.callout.fontSize }}>
            Tap or swipe left to toggle a bookmark. In the conversation, swipe right to reply or
            hold a message for both actions.
          </Text>
        </View>
      }
      renderItem={({ item }) => (
        <MessageRow
          saved
          jump={jump}
          quote={chat.byId(item.replyTo)}
          message={item}
          streaming={item.id === chat.streamId}
          toggle={chat.toggle}
        />
      )}
    />
  );
}

function App() {
  const chat = useConversation();
  const systemDark = useColorScheme() === "dark";
  const [dark, setDark] = useState(systemDark);
  const [reduce, setReduce] = useState(false);
  const [systemReduced, setSystemReduced] = useState(true);
  useEffect(() => {
    void AccessibilityInfo.isReduceMotionEnabled().then(setSystemReduced);
    const subscription = AccessibilityInfo.addEventListener(
      "reduceMotionChanged",
      setSystemReduced,
    );
    return () => subscription.remove();
  }, []);
  const reduced = systemReduced || reduce;
  const theme = dark ? passage.themes.dark : passage.themes.light;
  const { colors: c, text } = theme;
  const appearance = useMemo(() => ({ theme, reduced }), [theme, reduced]);
  const base = dark ? DarkTheme : DefaultTheme;
  return (
    <GestureHandlerRootView style={{ flex: 1 }}>
      <SafeAreaProvider>
        <KeyboardProvider>
          <StatusBar barStyle={dark ? "light-content" : "dark-content"} />
          <Appearance.Provider value={appearance}>
            <NavigationContainer
              theme={{
                ...base,
                colors: {
                  ...base.colors,
                  background: c.bg,
                  card: c["bg-raised"],
                  text: c.fg,
                  primary: c.accent,
                  border: c.line,
                },
              }}
            >
              <Stack.Navigator
                screenOptions={{
                  animation: reduced ? "none" : "default",
                }}
              >
                <Stack.Screen
                  name="Crew"
                  options={({ navigation }) => ({
                    title: passage.title,
                    headerTitle: () => (
                      <View style={{ alignItems: Platform.OS === "ios" ? "center" : "flex-start" }}>
                        <Text
                          numberOfLines={1}
                          accessibilityRole="header"
                          style={{
                            fontSize: text.headline.fontSize,
                            fontWeight: "600",
                            color: c.fg,
                          }}
                        >
                          {passage.title}
                        </Text>
                        <Text
                          numberOfLines={1}
                          style={{ fontSize: text.caption.fontSize, color: c["fg-muted"] }}
                        >
                          Crew · {chat.messages.length} messages
                        </Text>
                      </View>
                    ),
                    headerLeft: () => (
                      <Action
                        icon={chat.decision === "approve" ? "check" : "calendar"}
                        iconOnly
                        label={chat.decision ? actions[chat.decision].outcome : approval.title}
                        onPress={() => {
                          Keyboard.dismiss();
                          navigation.navigate("Calendar");
                        }}
                      />
                    ),
                    headerRight: () => (
                      <Action
                        icon="settings"
                        iconOnly
                        label="Settings and saved messages"
                        onPress={() => navigation.navigate("Settings")}
                      />
                    ),
                  })}
                >
                  {({ route }) => <Transcript chat={chat} target={route.params} />}
                </Stack.Screen>
                <Stack.Screen
                  name="Calendar"
                  options={{
                    presentation: "formSheet",
                    headerShown: false,
                    sheetAllowedDetents: [0.5, 1],
                    sheetGrabberVisible: true,
                    contentStyle: { backgroundColor: c["bg-raised"] },
                  }}
                >
                  {({ navigation }) => <Calendar chat={chat} close={() => navigation.goBack()} />}
                </Stack.Screen>
                <Stack.Screen name="Settings">
                  {({ navigation }) => (
                    <Settings
                      jump={(source) => navigation.popTo("Crew", { source })}
                      chat={chat}
                      options={[
                        { label: "Dark mode", value: dark, update: setDark },
                        {
                          label: systemReduced ? "Reduce motion (system)" : "Reduce motion",
                          value: reduced,
                          disabled: systemReduced,
                          update: setReduce,
                        },
                      ]}
                    />
                  )}
                </Stack.Screen>
              </Stack.Navigator>
            </NavigationContainer>
          </Appearance.Provider>
        </KeyboardProvider>
      </SafeAreaProvider>
    </GestureHandlerRootView>
  );
}

registerRootComponent(App);
