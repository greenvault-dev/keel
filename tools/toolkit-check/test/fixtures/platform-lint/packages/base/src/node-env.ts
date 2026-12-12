// Listed in the override; no Node reference is needed for that.
import { cwd } from "node:process";

export const env = (): string => cwd();
