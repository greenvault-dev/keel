import { defineConfig } from "vite";
// oxlint-disable-next-line import/no-default-export -- Vite entry
export default defineConfig({
  resolve: {
    conditions: ["keel-source", "browser", "module", "development|production"],
    dedupe: ["react", "react-dom"],
  },
});
