import type { Feature } from "@fixture/feature";
import { z } from "zod";

export const failure: z.ZodString = z.string();
export type Flag = Feature;
