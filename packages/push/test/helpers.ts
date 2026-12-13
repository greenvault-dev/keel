// Shared test fixtures: VAPID pairs made fresh for each run (nothing key-shaped is committed).

import { Secret } from "@keel-kit/env";
import { generateVAPIDKeys } from "web-push";
import type { KeyPair, Vapid } from "../src/server.ts";

export const KEY_PAIR: KeyPair = generateVAPIDKeys();
export const OTHER_PAIR: KeyPair = generateVAPIDKeys();
export const PUBLIC_KEY: string = KEY_PAIR.publicKey;
export const PRIVATE_KEY: string = KEY_PAIR.privateKey;
export const SUBJECT = "mailto:push@example.com";

export const vapid = (): Vapid => ({
  publicKey: PUBLIC_KEY,
  privateKey: new Secret(PRIVATE_KEY),
  subject: SUBJECT,
});
