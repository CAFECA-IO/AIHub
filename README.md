# AIHub

以單一 API Key 使用多家 AI 模型的聚合閘道（參考 OpenRouter）。以 CAFECA 數位身分登入，並以 Solana 上的 USDC 儲值使用額度。

完整規劃見 [docs/PLAN.md](docs/PLAN.md)。目前進度：**M3（Solana 入金，只接受 USDC）已部署到 devnet**。在 Caloud 設定入金相關的專案變數後即可測試。

## 專案結構

| 路徑 | 內容 | 狀態 |
| --- | --- | --- |
| `apps/gateway` | 對外 API（Hono）：`/v1/chat/completions`、`/v1/messages`、`/v1/models`、`/v1/key` | Anthropic 已接上 |
| `apps/web` | 主控台（Next.js）：CAFECA 登入、API 金鑰管理；並把 `/v1/*` 轉發到 gateway | 已實作 |
| `packages/auth` | Sign in with CAFECA 驗證、nonce／session／金鑰工具 | 已實作 |
| `apps/chain-worker` | Solana 入金：建立金庫代幣帳戶、歸集、依鏈上事件入帳 | 已實作 |
| `programs/aihub-deposit` | Solana 鏈上程式（Anchor）：金庫 PDA 與歸集 | 已實作，未審計 |
| `programs/aihub-deposit-tests` | 程式測試（Rust，在 LiteSVM 執行編譯後的程式） | 15 個測試 |
| `packages/solana` | 自行實作的 Solana 用戶端（base58、PDA 衍生、交易簽署、JSON-RPC）與入金程式的指令、事件解碼；不依賴第三方 Solana 套件 | 已實作 |
| `packages/db` | Drizzle schema 與 migration | 初版 schema |
| `packages/billing` | 儲值手續費與門檻、依價格級距計算成本 | 已實作 |
| `packages/providers` | 模型目錄與上游原價、OpenAI ↔ Anthropic 轉換 | Anthropic 已實作 |
| `deploy/` | 本機開發用的 compose 檔 | |
| `.caloud/` | Caloud 部署與驗證設定 | |


## 開發

需求：Node 24（見 `.nvmrc`）、pnpm、Docker。

```bash
pnpm install
cp .env.example .env
pnpm dev:infra        # 啟動本機 Postgres 與 Redis
pnpm dev              # gateway :8080、web :3000、chain-worker
```

| 指令 | 用途 |
| --- | --- |
| `pnpm typecheck` | 型別檢查 |
| `pnpm test` | 單元測試 |
| `pnpm build` | 建置所有服務 |
| `pnpm db:generate` | 修改 `packages/db/src/schema.ts` 後產生 migration |
| `pnpm db:migrate` | 套用 migration（需要 `DATABASE_URL`） |

gateway 在 `RUN_MIGRATIONS=1` 時會於啟動時自動套用 migration。

## 部署（Caloud）

AIHub 以 [Caloud](https://github.com/CAFECA-IO/Caloud) 專案的方式部署：Caloud 從這個儲存庫取得原始碼，依 `.caloud/compose.yml` 建置並啟動。

| 檔案 | 用途 |
| --- | --- |
| `.caloud/compose.yml` | 服務定義。有這個檔案時 Caloud 不做自動解析 |
| `.caloud/verify.yml` | 驗證階段的測試指令與煙霧測試路徑 |
| `Dockerfile` | 多目標：`--target gateway`、`web`、`chain-worker` |

- 對外服務是 `web`（port 3000）。Caloud 每個專案只有一個對外服務，所以 `/v1/*` 由 web 以串流方式轉發到 gateway（`apps/web/src/lib/gateway-proxy.ts`）。
- 資料庫密碼使用 Caloud 產生的 `${CALOUD_DB_PASSWORD}`，不需手動設定。
- **必須在 Caloud 專案變數設定 `ANTHROPIC_API_KEY`**（上游金鑰）。沒設定時 `/v1/chat/completions` 回 503。
- 選填 `AIHUB_ADMIN_ACCOUNTS`：可在主控台手動調整額度的管理者帳號（CAFECA 身分地址，逗號分隔）。入金功能上線前靠它加測試額度。
- **必須在 Caloud 專案變數設定 `AIHUB_PUBLIC_ORIGIN`**（例如 `https://aihub.example`）。CAFECA 登入簽章會綁定這個網址，它必須與瀏覽器網址列完全相同（含 `https://`，不含結尾斜線），否則無法登入。
- 其他機密（之後的上游金鑰主金鑰、Solana 操作金鑰）在 Caloud 專案的秘密變數設定。

本機要模擬 Caloud 的啟動方式：

```bash
CALOUD_DB_PASSWORD=dev docker compose --project-directory . -f .caloud/compose.yml up --build
```

## 登入與金鑰

- 登入採用 [Sign in with CAFECA](https://github.com/CAFECA-IO/cafeca)：後端發一次性 nonce，使用者在 CAFECA 錢包以 Passkey 簽署，後端以公開 RPC 呼叫身分合約的 `isValidSignature` 驗證。帳號主鍵是身分合約地址。
- 只接受本人的身分帳戶，AI 子錢包不可登入（檢查簽章的 validator 與帳戶是否安裝 KeyringValidator）。
- API 金鑰格式為 `sk-aihub-…`，只在建立時顯示一次，資料庫只存 SHA-256。
- 確認金鑰有效並查看餘額：

```bash
curl https://<專案網域>/v1/key -H "Authorization: Bearer sk-aihub-…"
```

本機開發時 `AIHUB_PUBLIC_ORIGIN` 設為 `http://localhost:3000`（CAFECA 允許 localhost）。

## 模型呼叫與計費

```bash
curl https://<專案網域>/v1/chat/completions \
  -H "Authorization: Bearer sk-aihub-…" -H "Content-Type: application/json" \
  -d '{"model": "anthropic/claude-haiku-5-5", "max_tokens": 1024, "messages": [{"role": "user", "content": "你好"}]}'
```

- 介面與 OpenAI Chat Completions 相容，支援文字與圖片輸入、system 訊息、`stop`、`max_tokens`、串流（含 `stream_options.include_usage`）。
- **尚未支援**（回 400）：工具呼叫、結構化輸出（`response_format`）、`n > 1`、logprobs、音訊。
- **會被略過的參數**：`temperature`、`top_p` 等取樣參數。Claude 5.5 系列收到這些參數會回錯誤，所以不轉發。
- 沒指定 `max_tokens` 時預設 16,000。Claude 5.5 系列的思考 token 算在輸出與 `max_tokens` 內，設太小回應容易被截斷。
- 模型與價格定義在 `packages/providers/src/catalog.ts`，`GET /v1/models` 會列出。上游調價時改這個檔案並重新部署。

### Anthropic 原生端點

`POST /v1/messages` 與 `POST /v1/messages/count_tokens` 把請求與回應原樣直通到 Anthropic，所以工具呼叫、思考區塊、提示快取都照 Anthropic 的方式運作，可直接搭配 Anthropic SDK：

```ts
import Anthropic from "@anthropic-ai/sdk";
const client = new Anthropic({ apiKey: "sk-aihub-…", baseURL: "https://<專案網域>" });
```

- 金鑰可放在 `x-api-key` 或 `Authorization: Bearer`。
- `model` 可寫 `claude-sonnet-5-5` 或 `anthropic/claude-sonnet-5-5`。
- `anthropic-version` 與 `anthropic-beta` 標頭原樣轉發。
- **不開放的項目**（回 400）：會另外計費而目前沒有計價的選項，包括伺服器端工具（網頁搜尋、程式執行等）、`speed`（fast mode）、`inference_geo`、`service_tier`、`container`、`mcp_servers`、`context_management`（伺服器端壓縮），以及任何未列入允許清單的頂層欄位。允許清單在 `packages/providers/src/native.ts`。
- 需要工具呼叫時請用這個端點；`/v1/chat/completions` 尚未支援工具。
- `count_tokens` 不計費。

計費方式：

1. 呼叫前以「估計的輸入 token + `max_tokens` 全部用完」算出成本上限，從額度預扣；不足回 402。
2. 呼叫後依上游回報的實際用量、以上游原價結算，退回差額。
3. 上游回錯誤（4xx／5xx、連不上）不收費。
4. 串流時若呼叫端中途斷線，AIHub 仍會把上游回應讀完再結算，所以**中途取消的請求仍以完整回應計費**。原因是上游只在串流結尾回報輸出 token（含不顯示的思考 token），中途放棄就無從得知實際成本。
5. gateway 異常中止而停在「進行中」的請求，30 分鐘後自動全額退回預扣。

每筆呼叫在帳本留下兩筆分錄（預扣、結算），餘額一律由帳本加總而來。請求與回應的內容不會保存，只記錄模型、token 數、成本與延遲。

## Solana 入金

### 運作方式

只接受 Solana 上的 **USDC**。程式初始化時指定唯一接受的代幣，之後不可更改；其他代幣（包含 USDT）無法歸集，也不會入帳。

1. 使用者在主控台按「取得入金位址」。chain-worker 以使用者的 CAFECA 身分地址衍生金庫 PDA，在鏈上為它建立 USDC 代幣帳戶，主控台顯示這個位址。金庫沒有私鑰。
2. 使用者把 USDC 轉進這個位址。chain-worker 每 20 秒檢查餘額，未達最低儲值金額時顯示為「已到帳、待入帳」。
3. 餘額達到門檻時，chain-worker 送出 `sweep`：程式把全額轉到設定中的金庫錢包，並發出 `Deposited` 事件。
4. 交易 finalized 後，chain-worker 從程式的交易紀錄讀出事件並入帳：帳本記一筆入金全額、一筆 5% 手續費。以（交易簽章, 事件位置）去重，重複處理不會重複入帳。

入金位址由程式 ID 衍生。`AIHUB_DEPOSIT_PROGRAM` 換成另一個程式時（例如從臨時 ID 換成正式 ID），chain-worker 會自動清掉事件游標並重設所有金庫，使用者會拿到新的入金位址；已入帳的紀錄不受影響。**換程式前要確認舊位址裡沒有尚未歸集的餘額。**

安全性質：

- `sweep` 任何人都能呼叫，但目的地只能是鏈上設定的金庫錢包，所以操作金鑰外洩也無法盜走資金。入帳以程式的交易紀錄為準，別人代為歸集一樣會入帳。
- 事件以自我 CPI 發出，需要只有本程式簽得出的位址，無法偽造，也不會像日誌一樣被截斷。
- 初始化只有程式的升級權限持有者能做；接受的代幣之後不可更改。
- 變更金庫錢包要等 48 小時才生效；管理權移交需要對方自己簽名接受。
- **程式尚未經過外部審計，不可部署到主網。**

### 不使用第三方 Solana JS 套件

repo 內沒有 `@solana/web3.js`、`@solana/kit`、`@solana-program/*` 這類套件。chain-worker 需要的功能都在 `packages/solana` 以 Node 內建模組實作，只涵蓋本專案用得到的部分：

| 功能 | 實作 |
| --- | --- |
| base58 | `base58.ts` |
| Ed25519 金鑰與簽章 | `ed25519.ts`，使用 `node:crypto` |
| 判斷位址是否在曲線上（衍生 PDA 所必需） | `ed25519.ts`，以 BigInt 實作，做法同 Solana 所用的 curve25519-dalek |
| PDA 與關聯代幣帳戶位址 | `address.ts` |
| 交易序列化與簽署（legacy 格式） | `transaction.ts` |
| JSON-RPC（以 `fetch` 呼叫，含限流重試） | `rpc.ts` |
| 系統程式、SPL Token、ATA 程式的指令 | `programs.ts` |

正確性的依據：PDA 衍生在移除參考套件前與它比對過 3,000 組隨機輸入，其中 40 組（含需要往下找多次 bump 的情況）留作固定測試向量；其餘測試使用實際從鏈上取得的位址、設定帳戶與事件資料。交易格式則以本機 validator 的端到端流程驗證。

### 開發與測試

需要 Rust 與 Solana 工具鏈（`cargo-build-sbf`）。

```bash
pnpm program:build    # 編譯成 programs/aihub-deposit/target/deploy/aihub_deposit.so
pnpm program:test     # 編譯後執行 15 個 Rust 程式測試（programs/aihub-deposit-tests）
pnpm test             # 其餘測試，含 packages/solana 的 17 個用戶端測試；不需要 Solana 工具鏈
```

程式測試放在獨立的 crate，測試工具的相依不會影響鏈上程式的相依與鎖定檔。`target/` 內含程式的金鑰，已列入 `.gitignore`。

目前 `declare_id!` 是開發用的臨時程式 ID。正式部署前要換成由部署者保管的金鑰所對應的位址。

### 目前的 devnet 部署

| 項目 | 值 |
| --- | --- |
| 程式 ID（開發用臨時 ID） | `7QT13oKnB4od5ErRnZzccMugBHQjCAg1LXqiDRSLQmAs` |
| 設定帳戶 | `BKhJhvDrKQe5HEbZiyQ2VqmEK8GPA5413PPr32LyxWxj` |
| 測試 USDC 的 mint（自建，不是 Circle 的 devnet USDC） | `F7WNxPiUwcZKj3h5EbLJdTGXUBJWVM7jARcjBqNUrsY7` |
| 金庫錢包、程式升級權限、測試 USDC 的鑄造權限 | `8rr2THSeoq3Lp44ZGHJzp5KDLiJWggHs4aEUZs3VN3pq` |
| 最低歸集金額 | 100 |

管理者目前仍是部署時使用的臨時金鑰（已不保留），並已提名 `8rr2…N3pq` 為新管理者。暫停、調整門檻、變更金庫、關閉空帳戶這些管理功能，要等 `8rr2…N3pq` 執行 `scripts/accept-admin.ts` 接受後才能使用；歸集與入帳不受影響。

部署時已用帳號 `0x0000000000000000000000000000000000000001` 做過一次 110 測試 USDC 的入金驗證。chain-worker 第一次以這個程式啟動時會掃到這筆事件，在資料庫入帳 104.50 額度給這個帳號；它無法登入，可以忽略。

舊版部署（程式 `5ZespQccYY2WqxRkdC53YW4JL8KXVomeS9yGGFWjeMAw`，同時接受測試 USDT 與測試 USDC）仍在 devnet 上，但與目前的後端不相容。它的升級權限在 `8rr2…N3pq`，可用 `solana program close` 收回約 1.18 SOL 的租金。

### 部署到 devnet

```bash
# 1. 部署程式（部署者成為升級權限持有者；需要約 3 SOL，部署完成後大部分會退回）
solana program deploy -u devnet \
  --program-id programs/aihub-deposit/target/deploy/aihub_deposit-keypair.json \
  programs/aihub-deposit/target/deploy/aihub_deposit.so

# 2. 建立測試用的 USDC、初始化設定、建立金庫錢包的代幣帳戶，並鑄測試代幣給自己
#    （要改用既有的代幣，例如 Circle 的 devnet USDC，加上 USDC_MINT=<mint>，並拿掉 MINT_TO）
SOLANA_RPC_URL=https://api.devnet.solana.com AIHUB_DEPOSIT_PROGRAM=<程式 ID> \
AUTHORITY_KEY="$(cat <部署者金鑰檔>)" TREASURY=<金庫錢包> MINT_TO=<要拿測試代幣的錢包> \
  pnpm --filter @aihub/chain-worker exec tsx scripts/setup-test-env.ts

# 3. 產生操作金鑰（只印在終端機上），並轉一些 SOL 給它付交易費與租金
pnpm --filter @aihub/chain-worker exec tsx scripts/new-keypair.ts

# 選用：從自己的錢包轉測試代幣到入金位址，模擬使用者入金
SOLANA_RPC_URL=https://api.devnet.solana.com FROM_KEY="$(cat <錢包金鑰檔>)" MINT=<mint> TO=<入金位址> AMOUNT_USD=120 \
  pnpm --filter @aihub/chain-worker exec tsx scripts/send-test-tokens.ts
```

接著在 Caloud 專案變數設定 `AIHUB_DEPOSIT_PROGRAM`、`SOLANA_OPERATOR_KEY`（秘密變數）、`SOLANA_CLUSTER=devnet`。三項都設定後 chain-worker 才會啟動入金流程；缺少或格式錯誤時它只待命並把原因寫進日誌，不會反覆重啟。

每開一個金庫，操作金鑰要付一個代幣帳戶的租金（約 0.0015 SOL，之後可由管理者關閉空帳戶收回），每次歸集付一筆交易費。

