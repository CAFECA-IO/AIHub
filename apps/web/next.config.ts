import path from "node:path";
import type { NextConfig } from "next";

const config: NextConfig = {
  // Info: (20261219 - Luphia) 產生可獨立執行的輸出，Docker 映像內不需要完整的 node_modules
  output: "standalone",
  outputFileTracingRoot: path.join(import.meta.dirname, "../.."),
  transpilePackages: ["@aihub/billing", "@aihub/db", "@aihub/auth", "@aihub/providers", "@aihub/borgchain", "@aihub/contracts"],
  // Info: (20261219 - Luphia) 壓縮交給前面的反向代理；避免壓縮層緩衝串流回應
  compress: false,
};

export default config;
