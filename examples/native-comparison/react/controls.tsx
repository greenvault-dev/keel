import { SymbolView, type SymbolViewProps } from "expo-symbols";
import { createContext, useContext } from "react";
import { Platform, Pressable, Text, View } from "react-native";
import { passage } from "./conversation";

const icons = {
  calendar: { ios: "calendar", android: "calendar_month" },
  settings: { ios: "gearshape", android: "settings" },
  send: { ios: "arrow.up", android: "send" },
  saved: { ios: "bookmark.fill", android: "bookmark_added" },
  save: { ios: "bookmark", android: "bookmark_add" },
  quote: { ios: "arrowshape.turn.up.left", android: "reply" },
  reply: { ios: "text.bubble", android: "chat" },
  history: { ios: "clock.arrow.circlepath", android: "history" },
  down: { ios: "arrow.down", android: "arrow_downward" },
  close: { ios: "xmark", android: "close" },
  check: { ios: "checkmark", android: "check" },
} satisfies Record<string, SymbolViewProps["name"]>;
type IconName = keyof typeof icons;

export const Appearance = createContext({ theme: passage.themes.light, reduced: false });
export function useAppearance() {
  const { theme, reduced } = useContext(Appearance);
  return {
    ...theme,
    reduced,
    themeKeyboard: theme === passage.themes.dark ? ("dark" as const) : ("light" as const),
  };
}

export function Icon({ name, color, size = 20 }: { name: IconName; color: string; size?: number }) {
  return (
    <SymbolView
      accessible={false}
      importantForAccessibility="no-hide-descendants"
      name={icons[name]}
      size={size}
      tintColor={color}
      style={{ width: size, height: size }}
    />
  );
}

interface ActionProps {
  icon?: IconName;
  label: string;
  iconOnly?: boolean;
  variant?: "plain" | "solid" | "soft";
  disabled?: boolean;
  onPress: () => void;
}

export function Action({
  icon,
  label,
  iconOnly,
  variant = "plain",
  disabled = false,
  onPress,
}: ActionProps) {
  const { colors: c, radius, space, text, size } = useAppearance();
  const solid = variant === "solid";
  const color = solid ? c["accent-ink"] : c.accent;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ disabled }}
      disabled={disabled}
      onPress={onPress}
      android_ripple={{ color: c.selection }}
      style={({ pressed }) => ({
        alignItems: "center",
        justifyContent: "center",
        minHeight: size.controlLg,
        minWidth: size.controlLg,
        opacity: disabled ? 0.45 : pressed && Platform.OS === "ios" ? 0.6 : 1,
        overflow: "hidden",
        borderRadius: radius.control,
      })}
    >
      <View
        style={{
          flexDirection: "row",
          alignItems: "center",
          justifyContent: "center",
          gap: space[2],
          minWidth: size.controlMd,
          minHeight: size.controlMd,
          borderRadius: radius.control,
          paddingHorizontal: iconOnly ? 0 : variant === "plain" ? space[1] : space[4],
          backgroundColor: solid
            ? c["accent-fill"]
            : variant === "soft"
              ? c["accent-soft"]
              : undefined,
        }}
      >
        {icon && <Icon name={icon} color={color} size={iconOnly ? 22 : 18} />}
        {!iconOnly && (
          <Text
            style={{
              color,
              fontSize: solid ? text.headline.fontSize : text.label.fontSize,
              fontWeight: "600",
              flexShrink: 1,
            }}
          >
            {label}
          </Text>
        )}
      </View>
    </Pressable>
  );
}
