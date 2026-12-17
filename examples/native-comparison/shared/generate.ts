import assert from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
import { BASE_ICONS } from "../../../packages/icons/src/index.ts";
import { KERNEL, KERNEL_FIXTURES, kernelCoverage } from "../../../packages/motion/src/fixtures.ts";
import { paper } from "../../../packages/theme/src/fixtures.ts";
import { projectNative } from "../../../packages/theme/src/native.ts";
import { CONTENT_IDS, HIT_MIN, PRIMITIVE_IDS } from "../../../packages/ui-contracts/src/index.ts";

function phone(mode: "light" | "dark") {
  const { colors, status, radius, space, text, size } = projectNative(paper, mode, "phone").tokens;
  return { colors, status, radius, space, text, size };
}

const passage = {
  version: 1,
  title: "Passage",
  count: 2000,
  pageSize: 100,
  templates: [
    { author: "Skipper", text: "One night out or two? We have the boat until Sunday." },
    { author: "You", text: "Two if we leave on Friday. I can get down to the dock by five." },
    {
      author: "Navigator",
      text: "How about the islands? We never got to see the old lighthouse last summer.",
    },
    { author: "Deck crew", text: "I still have the photo of us looking for it in the fog." },
    {
      author: "Skipper",
      text: "Let’s keep the first leg short. Dinner in the harbour, then out to the islands in the morning.",
    },
    { author: "You", text: "Who’s on breakfast?" },
    { author: "Cook", text: "I am. The little oven works again, so we can have warm bread." },
    { author: "Deck crew", text: "I’ll bring coffee and the big flask." },
    {
      author: "Navigator",
      text: "I put the chart and the harbour notes in the blue folder by the radio.",
    },
    { author: "You", text: "Found them. Do we still have the spare key?" },
    { author: "Skipper", text: "Yes, on the red float." },
    { author: "Cook", text: "How many for dinner on Friday? I’m making a shopping list." },
    { author: "You", text: "Five. I’ll pick up fruit at the market on my way over." },
    { author: "Deck crew", text: "The dock cart is booked for `17:00`. Meet by the gate?" },
    { author: "Skipper", text: "Perfect. Bring a soft bag if you can. The lockers are tiny." },
    {
      author: "Navigator",
      text: "I’ve added a **Saturday** leg to the draft. The lighthouse is a short walk from the landing.",
    },
    { author: "You", text: "Can you post the plan here so I can save it?" },
    {
      author: "Navigator",
      text: "Here’s the entry from `trip.txt`:\n\n```text\nFri  17:00  North dock\nSat  08:00  Island run\nSun  15:00  Back in port\n```",
    },
    {
      author: "Cook",
      text: "Breakfast at **07:30** on Saturday, then. I’ll set the dough out overnight.",
    },
    { author: "Skipper", text: "Shall we put the island trip on the crew calendar?" },
  ],
  reply: {
    author: "Navigator",
    intervalMs: 180,
    chunks: [
      "I checked ",
      "the notes ",
      "from our ",
      "last trip. ",
      "There’s a ",
      "footpath ",
      "from the ",
      "landing to ",
      "the lighthouse. ",
      "It goes ",
      "past the ",
      "old boat shed, ",
      "then up ",
      "through the pines. ",
      "We could ",
      "take lunch ",
      "and spend ",
      "the afternoon ",
      "on the beach ",
      "before heading ",
      "back to ",
      "the boat. ",
      "I’ll bring ",
      "a map ",
      "for the walk.",
    ],
  },
  approval: {
    title: "Add the island trip?",
    detail: "Put Saturday’s island run at 08:00 on the crew calendar.",
  },
  actions: {
    save: { label: "Save", outcome: "Message saved" },
    unsave: { label: "Unsave", outcome: "Message removed from saved" },
    approve: { label: "Approve", outcome: "Island trip added to the calendar" },
    decline: { label: "Decline", outcome: "Calendar unchanged" },
    send: { label: "Send", outcome: "Message sent" },
    older: { label: "Load older messages", outcome: "Older messages loaded" },
    stream: { label: "Stream reply", outcome: "Reply complete" },
  },
  themes: { light: phone("light"), dark: phone("dark") },
  reference: {
    primitives: PRIMITIVE_IDS,
    content: CONTENT_IDS,
    hitMin: HIT_MIN,
    icons: { send: BASE_ICONS.send, check: BASE_ICONS.check, close: BASE_ICONS.close },
    motion: KERNEL_FIXTURES.filter(({ fn }) => fn === "swipeStep" || fn === "detentOnRelease").map(
      ({ fn, cases }) => ({ fn, cases: cases.slice(0, 2) }),
    ),
  },
};

// Keep v1 usable even when the source fixtures change.
const { count, pageSize, templates, reply, reference, themes } = passage;
assert.equal(count, 2000);
assert.ok(Number.isSafeInteger(pageSize) && pageSize > 0);
assert.ok(templates.some(({ author }) => author === "You"));
assert.ok(templates.every(({ author, text }) => author.trim() && text.trim()));
assert.ok(reply.intervalMs > 0 && reply.chunks.length > 1 && reply.chunks.every(Boolean));
assert.notEqual(themes.light.colors.bg, themes.dark.colors.bg);
assert.deepStrictEqual(
  kernelCoverage(
    { swipeStep: KERNEL.swipeStep, detentOnRelease: KERNEL.detentOnRelease },
    reference.motion,
  ),
  [],
);

const file = new URL("./passage.json", import.meta.url);
if (process.argv[2] === "--write") {
  await writeFile(file, `${JSON.stringify(passage, null, 2)}\n`);
} else {
  assert.deepStrictEqual(process.argv.slice(2), [], "Use --write to regenerate");
  assert.deepStrictEqual(JSON.parse(await readFile(file, "utf8")), passage);
  console.log("passage.json matches the source");
}
