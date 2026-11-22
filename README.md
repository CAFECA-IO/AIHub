# AIHub

以單一 API Key 使用多家 AI 模型的聚合閘道（參考 OpenRouter）。以 CAFECA 數位身分登入，並以 Solana 上的 USDT / USDC 儲值使用額度。

完整規劃見 [docs/PLAN.md](docs/PLAN.md)。目前進度：**M2（Anthropic 模型呼叫與計量扣款，含原生端點）**。鏈上儲值（M3）尚未實作，額度暫由管理者手動加值。

## 專案結構

| 路徑 | 內容 | 狀態 |
| --- | --- | --- |
| `apps/gateway` | 對外 API（Hono）：`/v1/chat/completions`、`/v1/messages`、`/v1/models`、`/v1/key` | Anthropic 已接上 |
| `apps/web` | 主控台（Next.js）：CAFECA 登入、API 金鑰管理；並把 `/v1/*` 轉發到 gateway | 已實作 |
| `packages/auth` | Sign in with CAFECA 驗證、nonce／session／金鑰工具 | 已實作 |
| `apps/chain-worker` | Solana 入金監聽與歸集 | M0 空殼（只有心跳） |
| `packages/db` | Drizzle schema 與 migration | 初版 schema |
| `packages/billing` | 儲值手續費與門檻、依價格級距計算成本 | 已實作 |
| `packages/providers` | 模型目錄與上游原價、OpenAI ↔ Anthropic 轉換 | Anthropic 已實作 |
| `deploy/` | 本機開發用的 compose 檔 | |
| `.caloud/` | Caloud 部署與驗證設定 | |

之後的里程碑會加入 `programs/aihub-deposit`（M3）。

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

