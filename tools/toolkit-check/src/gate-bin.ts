#!/usr/bin/env node
// The workspace bin behind `pnpm check`; run from source with --conditions=keel-source.
import { main } from "./gate.ts";

process.exitCode = main(process.argv.slice(2));
