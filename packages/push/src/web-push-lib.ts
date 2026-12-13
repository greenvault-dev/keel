// The web-push library seam, neutral so the fake in ./testing can name it. webPushLib, the real one, is in
// web-push-transport.ts.

import type { Urgency } from "./send.ts";

/** What web-push answers a send with. keel's own type, so no published declaration names web-push. */
export interface WebPushLib {
  sendNotification(
    subscription: { endpoint: string; keys: { p256dh: string; auth: string } },
    payload: string,
    options: {
      vapidDetails: { subject: string; publicKey: string; privateKey: string };
      TTL: number;
      urgency: Urgency;
      topic?: string;
      /** A socket idle timeout in ms; the transport's own deadline covers a slow drip. */
      timeout: number;
      /** Aborted when the transport's deadline passes: the lib then ends the request and frees its socket. */
      signal: AbortSignal;
    },
  ): Promise<{ statusCode: number }>;
}
