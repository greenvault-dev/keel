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
    "a block with bad data beside a good one",
    [image, { ...image, data: "?".repeat(9) }, ...text("Saved")],
    [image, ...text(JSON.stringify({ ...image, data: "left out" })), ...text("Saved")],
  ],
  [
    "a block beside another value",
    [...text("Saved"), "a", { id: 1 }],
    [...text("Saved"), ...text("a"), ...text('{"id":1}')],
  ],
  [
    "a row of the tool's own that looks like a block",
    [
      { type: "text", data: "Meeting at 10" },
      { type: "image", data: "x:map" },
    ],
    [...text('{"type":"text","data":"Meeting at 10"}'), ...text('{"type":"image","data":"x:map"}')],
  ],
  ["a data URL", [{ ...image, data: "data:image/png;base64,aGk=" }], [image]],
  ["wrapped lines", [{ ...image, data: "aG\r\nk=\n" }], [image]],
  ["no padding", [{ ...image, data: "aGk" }], [image]],
  [
    "a wrapped blob",
    [{ type: "resource", resource: { uri: "x:1", blob: "aG\nk" } }],
    [{ type: "resource", resource: { uri: "x:1", blob: "aGk=" } }],
  ],
])("reads %s", (_, content, blocks) => {
  expect(toolContent(content)).toEqual(blocks);
});
