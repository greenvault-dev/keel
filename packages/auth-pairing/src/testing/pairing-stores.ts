import { memoryRecords } from "@keel-kit/auth/testing/auth-stores";
import { type PairingStores, stores } from "../storage.ts";
export function memoryPairingStores(): PairingStores {
  return stores(memoryRecords(), memoryRecords());
}
