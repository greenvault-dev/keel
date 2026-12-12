import { failure } from "@fixture/result";
import { existsSync } from "node:fs";

export const check = (path: string): boolean => existsSync(path) && failure !== undefined;
