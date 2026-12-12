import { z } from "zod";

export const failure: z.ZodString = z.string().min(1);
