#!/usr/bin/env node
import { socketArgument } from "./socket-argument.ts";

const path = socketArgument();
if (path) {
  const { connectRenderer } = await import("./pdf-sidecar.ts");
  const client = connectRenderer(path);
  process.exitCode = (await client.health()) ? 0 : 1;
  await client.close();
}
