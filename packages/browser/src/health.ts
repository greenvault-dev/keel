#!/usr/bin/env node
import { connectRenderer } from "./pdf-sidecar.ts";

const path = process.argv[2];
if (!path) process.exitCode = 2;
else {
  const client = connectRenderer(path);
  process.exitCode = (await client.health()) ? 0 : 1;
  await client.close();
}
