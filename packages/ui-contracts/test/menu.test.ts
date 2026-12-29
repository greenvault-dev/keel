import { expect, it, vi } from "vitest";
import { menuGroups, orderMenu, textMenuCommands } from "../src/index.ts";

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

it("offers undo only for text that can change, and keeps the sections in one order", () => {
  const effects = { copy() {}, paste() {}, changed() {} };
  const target = { selected: "Draft", valid: () => true, focus() {}, replace() {} };
  const undo = vi.fn();
  const commands = textMenuCommands({ ...target, readOnly: false, undo, redo: null }, effects);
  expect(commands.at(-1)).toMatchObject({ id: "redo", disabled: true });
  commands.find(({ id }) => id === "undo")?.run();
  expect(undo).toHaveBeenCalledTimes(1);
  expect(
    textMenuCommands({ ...target, readOnly: true, undo }, effects).map(({ id }) => id),
  ).toEqual(["copy"]);
  const own = [
    { id: "remove", section: "danger" },
    { id: "comment", section: "first" },
    { id: "rename" },
    { id: "move", section: "rest" },
  ];
  expect(
    menuGroups(orderMenu([...own, ...commands])).map((group) => group.map(({ id }) => id)),
  ).toEqual([
    ["undo", "redo"],
    ["comment"],
    ["cut", "copy", "paste"],
    ["remove"],
    ["rename", "move"],
  ]);
});
