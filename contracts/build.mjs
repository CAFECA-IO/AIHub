// Info: (20261219 - Luphia) 編譯入金合約，寫出 out/AIHubDeposit.json（ABI 與位元組碼）與 out/AIHubDeposit.ts（給 TypeScript 用）。
//
// Info: (20261219 - Luphia)   pnpm --filter @aihub/contracts build:contracts   # 改了 src/AIHubDeposit.sol 之後重建
// Info: (20261219 - Luphia)   pnpm --filter @aihub/contracts check             # out/ 與原始碼不一致時失敗（CI 與測試前都會跑）
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { compile } from "./compile.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const check = process.argv.includes("--check");
const NAME = "AIHubDeposit";

const c = compile()[NAME];
if (!c) throw new Error(`找不到合約 ${NAME}`);

const json = `${JSON.stringify({ contractName: NAME, compiler: "solc 0.8.30", abi: c.abi, bytecode: c.bytecode, deployedBytecode: c.deployedBytecode }, null, 2)}\n`;
const ts = `// Info: (20261219 - Luphia) 由 contracts/build.mjs 產生，請勿手動修改。來源：contracts/src/${NAME}.sol（solc 0.8.30）。
export const aihubDepositAbi = ${JSON.stringify(c.abi, null, 2)} as const;

/** Info: (20261219 - Luphia) 部署用的位元組碼（建構子參數接在後面） */
export const aihubDepositBytecode = "${c.bytecode}" as const;
`;

const files = { [`${NAME}.json`]: json, [`${NAME}.ts`]: ts };
let stale = false;
for (const [file, content] of Object.entries(files)) {
  const p = path.join(here, "out", file);
  if (check) {
    if (!fs.existsSync(p) || fs.readFileSync(p, "utf8") !== content) {
      console.error(`contracts/out/${file} 與原始碼不一致，請執行 pnpm --filter @aihub/contracts build:contracts`);
      stale = true;
    }
  } else {
    fs.mkdirSync(path.dirname(p), { recursive: true });
    fs.writeFileSync(p, content);
    console.log(`wrote contracts/out/${file}`);
  }
}
if (stale) process.exit(1);
