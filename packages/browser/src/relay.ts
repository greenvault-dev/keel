#!/usr/bin/env node
import { connectRenderer, createFrameReader, encodeFrame } from "./pdf-sidecar.ts";

const path = process.argv[2];
if (!path) process.exitCode = 2;
else {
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
