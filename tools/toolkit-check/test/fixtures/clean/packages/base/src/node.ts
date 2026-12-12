/// <reference types="node" />
// Node subpath.
import { readFileSync } from "node:fs";
import type { Clock } from "./index.ts";

export const read = (path: string): string => readFileSync(path, "utf8");
export const systemClock: Clock = { now: () => 0 };
