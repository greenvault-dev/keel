import { type UserConfig } from "vite";

const config: UserConfig = {
  resolve: {
    conditions: ["keel-source", "browser", "module", "development|production"],
    dedupe: ["react", "react-dom"],
  },
};
// oxlint-disable-next-line import/no-default-export -- Vite entry
export default config;
