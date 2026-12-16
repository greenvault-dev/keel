#!/usr/bin/env node
import { main } from "./index.ts";

const env: Record<string, string> = {};
for (const [k, v] of Object.entries(process.env)) if (v !== undefined) env[k] = v;
process.exitCode = await main(process.argv.slice(2), env);
