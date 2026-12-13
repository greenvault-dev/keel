// The names both ends of a transport agree on, kept apart from the server code so a client imports
// nothing of it.

/** The query parameters the SSE transport adds to the app's URL. */
export const SSE_FROM_PARAM = "from";
export const SSE_WIRE_PARAM = "wire";

/** The channel tag of log frames on a WebSocket the app shares with its other traffic. */
export const LOG_CHANNEL = "log";

/** A parsed frame object, or its JSON text parsed; undefined for anything else. */
export function frameObject(raw: unknown): Record<string, unknown> | undefined {
  let value = raw;
  if (typeof raw === "string") {
    try {
      value = JSON.parse(raw);
    } catch {
      return undefined;
    }
  }
  if (typeof value !== "object" || value === null || Array.isArray(value)) return undefined;
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(value)) out[k] = v;
  return out;
}
