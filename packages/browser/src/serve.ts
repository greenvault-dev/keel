#!/usr/bin/env node
import { socketArgument } from "./socket-argument.ts";

const path = socketArgument();
if (path) {
  const { launchPdfRenderer } = await import("./pdf.ts");
  const { serveRenderer } = await import("./pdf-sidecar.ts");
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
