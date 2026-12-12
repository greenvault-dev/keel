// The list equality behind CopyProvider's stable identities: an inline array of the same namespaces
// must count as unchanged, so the runtime and the hooks' values survive a parent's re-render.
import { describe, expect, it } from "vitest";
import { sameItems } from "../src/same-items.ts";
import { filesCopy, statusCopy } from "./support/namespaces.ts";

describe("sameItems", () => {
  it("treats a new array of the same items in the same order as the same list", () => {
    expect(sameItems([filesCopy, statusCopy], [filesCopy, statusCopy])).toBe(true);
    expect(sameItems([], [])).toBe(true);
  });

  it("sees an item added, removed, replaced or moved", () => {
    expect(sameItems([filesCopy], [filesCopy, statusCopy])).toBe(false);
    expect(sameItems([filesCopy, statusCopy], [filesCopy])).toBe(false);
    expect(sameItems([filesCopy], [{ ...filesCopy }])).toBe(false);
    expect(sameItems([filesCopy, statusCopy], [statusCopy, filesCopy])).toBe(false);
  });
});
