export const fakeClock = (): { now(): number } => ({ now: () => 0 });
