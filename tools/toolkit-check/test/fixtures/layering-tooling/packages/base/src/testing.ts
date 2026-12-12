import type { check } from "@fixture/checker";
import type { Clock } from "./index.ts";

export const clockContract: { readonly name: string } = { name: "clock" };
export function describeClockConformance(make: () => Clock): void {
  make();
}
export type Check = typeof check;
