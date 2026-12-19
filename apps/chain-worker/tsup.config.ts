import { defineConfig } from "tsup";

// Info: (20261219 - Luphia) 把所有相依套件打包進單一檔案，映像內不需要 node_modules
export default defineConfig({
  entry: ["src/index.ts"],
  format: "esm",
  platform: "node",
  target: "node22",
  noExternal: [/.*/],
  clean: true,
  banner: { js: "import { createRequire as __cr } from 'node:module'; const require = __cr(import.meta.url);" },
});
