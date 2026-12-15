#!/usr/bin/env node
import { launchPdfRenderer } from "./pdf.ts";
import { serveRenderer } from "./pdf-sidecar.ts";

const path = process.argv[2];
if (!path) process.exitCode = 2;
else {
  const env: Record<string, string> = {};
  for (const key of ["PATH", "HOME", "TMPDIR", "LANG", "SYSTEMROOT"])
    if (process.env[key]) env[key] = process.env[key];
  const renderer = await launchPdfRenderer({
    launch: { env },
    maxConcurrent: 2,
    maxQueued: 8,
    closeTimeoutMs: 3000,
  });
  try {
    const server = await serveRenderer(path, renderer);
    const stop = () => {
      void server.close().then(() => renderer.close());
    };
    process.once("SIGTERM", stop);
    process.once("SIGINT", stop);
  } catch {
    await renderer.close();
    process.exitCode = 1;
  }
}
