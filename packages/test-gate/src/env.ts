// The one name both entries read: the gate sets it, ./vitest sizes workers by it.

/** Set to "1" in the environment of a gated run's command; a gate started inside it takes no lock. */
export const GATE_ENV = "KEEL_TEST_GATE";
