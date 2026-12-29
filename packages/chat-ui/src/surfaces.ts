/** The menus of the chat, by the names an app's menu policy sees. */
export const CHAT_SURFACES = ["message", "mode", "result", "thread"] as const;
export type ChatSurface = (typeof CHAT_SURFACES)[number];
