// One connect attempt bounded on the injected clock, shared by connectWithRetry and the listener.
import { type Clock, withTimeout } from "@keel-kit/base";
import { Client, type ClientConfig } from "pg";

const swallow = (): void => {};

export type ConnectAttempt =
  | { readonly ok: true; readonly client: Client }
  | { readonly ok: false; readonly cause: unknown };

/**
 * Opens one client. A connect that has not finished after timeoutMs on the clock is abandoned: the
 * client is ended, pg's timer of the same length destroys its socket, and any late error it emits is
 * swallowed, so nothing escapes after the attempt.
 */
export async function connectOnce(
  config: ClientConfig,
  timeoutMs: number,
  clock: Clock,
): Promise<ConnectAttempt> {
  // pg's own connect timer destroys the socket of an abandoned attempt; end() alone only half-closes it.
  const client = new Client({ ...config, connectionTimeoutMillis: timeoutMs });
  // A client that fails while connecting may also emit "error"; without a listener Node would throw.
  client.on("error", swallow);
  const connecting = client.connect().then(
    () => ({ ok: true as const }),
    (cause: unknown) => ({ ok: false as const, cause }),
  );
  const waited = await withTimeout(connecting, timeoutMs, { clock });
  if (waited.ok && waited.value.ok) {
    client.removeListener("error", swallow);
    return { ok: true, client };
  }
  void client.end().catch(swallow);
  if (waited.ok && !waited.value.ok) return { ok: false, cause: waited.value.cause };
  return { ok: false, cause: new Error(`connect did not finish in ${timeoutMs} ms`) };
}
