import type { JSX } from "react";
import { label, ui } from "./registry.ts";

interface FilterProps {
  name: string;
  values: readonly string[];
  display?: (id: string) => string;
  value: string;
  onChange: (value: string) => void;
}

export function Filter({ name, values, value, onChange, display }: FilterProps): JSX.Element {
  const options = [...new Set(values)].toSorted();
  if (value && !options.includes(value)) options.unshift(value);
  return (
    <ui.Field
      kind="select"
      label={label(name)}
      value={value}
      options={[
        { value: "", label: label("All") },
        ...options.map((v) => ({ value: v, label: label(display?.(v) ?? v) })),
      ]}
      onChange={onChange}
    />
  );
}
