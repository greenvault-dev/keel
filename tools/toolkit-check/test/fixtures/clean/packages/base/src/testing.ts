import type { Clock } from "./index.ts";

export const clockContract: { readonly name: string } = { name: "clock" };
export function describeClockConformance(make: () => Clock): void {
  make();
}
