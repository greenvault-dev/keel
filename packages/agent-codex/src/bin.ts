#!/usr/bin/env node
import { parseArgs } from "node:util";
import { formatSnapshot } from "@keel-kit/agent-contract/testing/snapshot";
import { probeContract } from "./probe.ts";

const { values } = parseArgs({
  options: {
    candidate: { type: "string" },
    cache: { type: "string" },
    snapshot: { type: "boolean" },
  },
});
const live = await probeContract({
  ...(values.candidate ? { candidate: values.candidate } : {}),
  ...(values.cache ? { cacheRoot: values.cache } : {}),
});
process.stdout.write(values.snapshot ? formatSnapshot(live) : JSON.stringify(live) + "\n");
