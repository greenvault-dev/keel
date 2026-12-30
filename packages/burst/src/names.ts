// A machine's name carries its expiry, so any later call on any computer can tell which ones to delete.
import type { Random } from "@keel-kit/base";

export const MACHINE_PREFIX = "keel-burst";
const NAME = /^keel-burst-([0-9a-z]{1,9})-[0-9a-f]{8}$/;

/** `keel-burst-<expiry in seconds, base 36>-<8 random hex digits>` */
export function machineName(expiresAt: number, random: Random): string {
  const tail = Buffer.from(random.bytes(4)).toString("hex");
  return `${MACHINE_PREFIX}-${Math.ceil(expiresAt / 1000).toString(36)}-${tail}`;
}

/** The expiry in epoch milliseconds; undefined for a machine burst did not start. */
export function machineExpiry(name: string): number | undefined {
  const seconds = NAME.exec(name)?.[1];
  return seconds === undefined ? undefined : Number.parseInt(seconds, 36) * 1000;
}
