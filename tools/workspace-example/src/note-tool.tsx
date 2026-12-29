// A tool of the app and the row it leaves in the answer. The README of chat-ui explains it part by part.
import type { InprocTool } from "@keel-kit/agent-contract";
import type { ProductFold } from "@keel-kit/chat-state";
import type { ChatRegistry, ProductRenderer } from "@keel-kit/chat-ui";
import { defineEventTypes } from "@keel-kit/event-log";
import { z } from "zod";

// 1. What the tool leaves in the log. The log refuses a type that nobody declared.
const NoteSchema = z.object({
  type: z.literal("note.saved"),
  text: z.string(),
  turnId: z.string().exactOptional(),
});
type Note = z.infer<typeof NoteSchema>;
export const noteTypes = defineEventTypes({
  prefix: "note.",
  version: 1,
  types: { "note.saved": NoteSchema },
});

// 2. The tool. `turnId` is the answer that called it, and `write` puts the note into the log of the chat.
const InputSchema = z.object({ text: z.string().min(1) });
export function noteTool(write: (note: Note) => Promise<unknown>): InprocTool {
  return {
    name: "save_note",
    title: "Save a note",
    description: "Save a short note for the person",
    inputSchema: {
      type: "object",
      properties: { text: { type: "string" } },
      required: ["text"],
    },
    async run(input, { turnId }) {
      const { data } = InputSchema.safeParse(input);
      if (!data) return { content: "The note has no text.", isError: true };
      await write({ type: "note.saved", text: data.text, ...(turnId && { turnId }) });
      return { content: "Saved." };
    },
  };
}

// 3. What the store makes of an event of this kind: one row, in the answer with this turn.
export const noteFold: ProductFold = {
  prefix: "note.",
  key: (event) => String(event.seq),
  fold: (_, event) => event.body,
  turnId: (state) => NoteSchema.safeParse(state).data?.turnId,
};

// 4. What the person sees. Pass it to createChatUi as `products: { "note.": noteRow }`.
export const noteRow: ProductRenderer<ChatRegistry> = (row, _, { ResultRow }) => {
  const { data: note } = NoteSchema.safeParse(row.data);
  return (
    note && <ResultRow id={row.key} title={{ data: "Saved a note" }} line={{ data: note.text }} />
  );
};
