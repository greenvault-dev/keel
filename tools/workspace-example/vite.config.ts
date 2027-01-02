import { defineConfig } from "vite";
import { openHost } from "./src/server.ts";

function isPrinter(value: unknown): value is typeof import("./src/print.tsx") {
  return (
    typeof value === "object" &&
    !!value &&
    "printLayout" in value &&
    typeof value.printLayout === "function" &&
    "printMarkup" in value &&
    typeof value.printMarkup === "function"
  );
}

export default defineConfig({
  server: { host: "127.0.0.1", cors: false },
  resolve: { conditions: ["keel-source", "module", "browser", "development|production"] },
  ssr: {
    noExternal: [/^@keel-kit\//],
    resolve: { conditions: ["keel-source", "module", "node", "development|production"] },
  },
  plugins: [
    {
      name: "local-workspace",
      async configureServer(server) {
        if (server.config.server.host !== "127.0.0.1")
          throw new Error("Run the example on loopback only");
        const host = await openHost(async () => {
          const printer = await server.ssrLoadModule("/src/print.tsx");
          if (!isPrinter(printer)) throw new Error("Missing print layout");
          return printer;
        });
        server.httpServer?.once("close", () => void host.close());
        server.middlewares.use((request, response, next) => {
          host.serve(request, response, next).catch((error) => {
            if (response.destroyed) return;
            if (response.headersSent) response.destroy();
            else next(error);
          });
        });
      },
    },
  ],
});
