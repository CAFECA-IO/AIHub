// Info: (20261219 - Luphia) 以 solc（npm 的 solcjs 0.8.30，與 BorgChain 的合約同版）編譯 src/ 與 test/ 下的合約。
// Info: (20261219 - Luphia) 除了編譯器沒有其他相依。
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
const here = path.dirname(fileURLToPath(import.meta.url));

/** @returns {Record<string, { abi: unknown[], bytecode: `0x${string}`, deployedBytecode: `0x${string}` }>} Info: (20261219 - Luphia) 以合約名稱為鍵 */
export function compile() {
  const solc = require("solc");
  const sources = {};
  for (const dir of ["src", "test"]) {
    for (const f of fs.readdirSync(path.join(here, dir)).sort()) {
      if (f.endsWith(".sol")) sources[`${dir}/${f}`] = { content: fs.readFileSync(path.join(here, dir, f), "utf8") };
    }
  }
  const input = {
    language: "Solidity",
    sources,
    settings: {
      optimizer: { enabled: true, runs: 200 },
      evmVersion: "prague",
      // Info: (20261219 - Luphia) 不附中繼資料雜湊：位元組碼只取決於原始碼與編譯設定，--check 才能逐位元組比對
      metadata: { bytecodeHash: "none", appendCBOR: false },
      outputSelection: { "*": { "*": ["abi", "evm.bytecode.object", "evm.deployedBytecode.object"] } },
    },
  };
  const output = JSON.parse(solc.compile(JSON.stringify(input)));
  // Info: (20261219 - Luphia) 編譯錯誤一律失敗；src/ 的警告也視為失敗，測試輔助合約（test/）的警告不擋
  const problems = (output.errors ?? [])
    .filter((e) => e.severity === "error" || !e.sourceLocation?.file?.startsWith("test/"))
    .map((e) => e.formattedMessage);
  if (problems.length > 0) throw new Error(`solc:\n${problems.join("\n")}`);

  const out = {};
  for (const contracts of Object.values(output.contracts)) {
    for (const [name, c] of Object.entries(contracts)) {
      out[name] = { abi: c.abi, bytecode: `0x${c.evm.bytecode.object}`, deployedBytecode: `0x${c.evm.deployedBytecode.object}` };
    }
  }
  return out;
}
