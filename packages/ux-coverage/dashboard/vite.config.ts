import { type UserConfig } from "vite";

const config: UserConfig = {
  // The installed dashboard must also open from a single offline HTML file.
  build: {
    modulePreload: false,
    cssCodeSplit: false,
    rolldownOptions: { output: { codeSplitting: false } },
  },
  resolve: {
    conditions: ["keel-source", "browser", "module", "development|production"],
    dedupe: ["react", "react-dom"],
  },
};
// oxlint-disable-next-line import/no-default-export -- Vite entry
export default config;
