import path from "node:path";
import type { NextConfig } from "next";

const config: NextConfig = {
  // 產生可獨立執行的輸出，Docker 映像內不需要完整的 node_modules
  output: "standalone",
  outputFileTracingRoot: path.join(import.meta.dirname, "../.."),
  transpilePackages: ["@aihub/billing"],
};

export default config;
