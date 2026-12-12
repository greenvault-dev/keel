/// <reference types="node" />
// Node subpath: its entry and two of its helpers are missing from the override; a third is listed.
import type { Clock } from "./index.ts";
import { argv } from "./node-argv.ts";
import { env } from "./node-env.ts";
import { read } from "./node-read.ts";

export const systemClock: Clock = { now: () => 0 };
export const inputs = (): readonly unknown[] => [argv(), env(), read("x")];
