#!/usr/bin/env node
// The workspace bin behind `pnpm check:toolkit`; run from source with --conditions=keel-source.
import { main } from "./cli.ts";

process.exitCode = await main(process.argv.slice(2), { fetch: (url, init) => fetch(url, init) });
