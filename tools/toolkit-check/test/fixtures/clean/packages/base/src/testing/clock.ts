import type { Clock } from "../index.ts";

export const fakeClock = (): Clock => ({ now: () => 0 });
