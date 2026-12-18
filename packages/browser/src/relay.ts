#!/usr/bin/env node
import { socketArgument } from "./socket-argument.ts";

const path = socketArgument();
if (path) {
  const { connectRenderer, createFrameReader, encodeFrame } = await import("./pdf-sidecar.ts");
  const client = connectRenderer(path);
  const reader = createFrameReader();
  try {
    for await (const chunk of process.stdin) {
      for (const message of reader.push(chunk))
        process.stdout.write(encodeFrame(await client.exchange(message)));
    }
    reader.end();
  } catch {
    process.exitCode = 1;
  } finally {
    await client.close();
  }
}
