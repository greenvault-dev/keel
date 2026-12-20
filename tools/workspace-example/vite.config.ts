import { defineConfig } from "vite";
import { openHost } from "./src/server.ts";

export default defineConfig({
  server: { host: "127.0.0.1", cors: false },
  resolve: { conditions: ["keel-source", "module", "browser", "development|production"] },
  plugins: [
    {
      name: "local-workspace",
      async configureServer(server) {
        if (server.config.server.host !== "127.0.0.1")
          throw new Error("Run the example on loopback only");
        const host = await openHost();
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
