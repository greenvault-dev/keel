import { expect, it, vi } from "vitest";
import { textMenuCommands } from "../src/index.ts";

it("checks the captured selection again after clipboard access", () => {
  let active = true;
  let copied: (() => void) | undefined;
  let paste: ((text: string) => void) | undefined;
  const replace = vi.fn();
  const changed = vi.fn();
  const items = textMenuCommands(
    {
      selected: "Draft",
      readOnly: false,
      valid: () => active,
      selectAll() {},
      focus() {},
      replace,
    },
    {
      label: (key) => ({ data: key }),
      copy: (_text, cut) => {
        copied = cut;
      },
      paste: (insert) => {
        paste = insert;
      },
      changed,
    },
  );
  expect(items.map((item) => item.id)).toEqual(["cut", "copy", "paste", "selectAll"]);
  items.find((item) => item.id === "cut")?.run();
  expect(replace).not.toHaveBeenCalled();
  copied?.();
  expect(replace).toHaveBeenCalledWith("");
  items.find((item) => item.id === "paste")?.run();
  active = false;
  paste?.("Unrelated");
  copied?.();
  expect(changed).toHaveBeenCalledTimes(2);
  expect(replace).toHaveBeenCalledTimes(1);
});
