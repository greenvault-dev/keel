import { iconSvg } from "@keel-kit/icons";
import type { JSX } from "react";
import { useUi } from "./provider.tsx";

export function Glyph({
  icon,
  px,
}: {
  icon: Parameters<typeof iconSvg>[0];
  px: number;
}): JSX.Element {
  const { theme } = useUi();
  return (
    <span
      aria-hidden="true"
      className="ui-glyph"
      dangerouslySetInnerHTML={{
        __html: iconSvg(icon, { stroke: theme.icons.stroke, size: px }),
      }}
    />
  );
}
