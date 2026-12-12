import { readFileSync } from "node:fs";
import { z } from "zod";

export const failure: z.ZodString = z.string();
export const read = (p: string): string => readFileSync(p, "utf8");
