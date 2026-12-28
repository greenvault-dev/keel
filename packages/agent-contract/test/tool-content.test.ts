import { expect, it } from "vitest";
import { toolContent } from "../src/index.ts";

const text = (value: string) => [{ type: "text", text: value }];
const image = { type: "image", data: "aGk=", mimeType: "image/png" };

it.each([
  ["a string", "Saved", text("Saved")],
  ["blocks", [...text("Saved"), image], [...text("Saved"), image]],
  ["no block", [], []],
  ["an object", { id: 1 }, text('{"id":1}')],
  ["null", null, text("null")],
  ["a list of other values", ["a", 1], text('["a",1]')],
  [
    "a block with bad data",
    [{ ...image, data: "?" }],
    text(JSON.stringify([{ ...image, data: "?" }])),
  ],
])("reads %s", (_, content, blocks) => {
  expect(toolContent(content)).toEqual(blocks);
});
