/// <reference types="node" />
import { failure } from "@fixture/result";
import { z } from "zod";

export interface Clock {
  now(): number;
}

export const reason: z.ZodString = failure;
export const shape: z.ZodNumber = z.number();
