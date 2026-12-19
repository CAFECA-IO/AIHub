// Info: (20261219 - Luphia) 把 repo 的 docs/API.md 轉成可匯入的模組。docs/API.md 是 API 文件的單一來源，
// Info: (20261219 - Luphia) 網站的「API 文件」頁由它產生；這個檔案在 build、dev、typecheck 之前執行。
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const source = join(here, "../../../docs/API.md");
const out = join(here, "../src/generated/api-doc.ts");
const md = readFileSync(source, "utf8");
mkdirSync(dirname(out), { recursive: true });
writeFileSync(out, `// Info: (20261219 - Luphia) 由 scripts/gen-docs.mjs 從 docs/API.md 產生，請勿手動修改\nexport const API_DOC = ${JSON.stringify(md)};\n`);
console.log(`generated ${out} (${md.length} chars)`);
