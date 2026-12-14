<p align="center"><img src="docs/brand/aihub-logo.svg" alt="AIHub" width="220"></p>

# AIHub

以單一 API Key 使用多家 AI 模型的聚合閘道（參考 OpenRouter）。以 CAFECA 數位身分登入，並以 Solana 上的 USDC 儲值使用額度。

> 2026-12-14：付費方式改為 BorgChain 的原生幣 BOLT，取消 Solana 上的 USDC；AI 代理可以用純 API 自行儲值。設計已定案、尚未實作，見下方「以 BOLT 付費與 AI 代理自行儲值」與 [docs/PLAN.md](docs/PLAN.md) 第 7、16 節。本文件其餘關於 USDC 與 Solana 入金的說明是目前程式的狀態。

目前進度：登入、API 金鑰、七家上游（Anthropic、OpenAI、Gemini、Grok、DeepSeek、Qwen、Kimi）的模型呼叫與計量扣款、優惠券、內部服務金鑰、管理後臺已實作；Solana 入金（只接受 USDC）已部署到 devnet。自動選擇模型是規劃中的設計；記憶、知識庫、技能、工具不在本專案的範圍，由外部專案提供。見下方「設計總覽」。完整規劃與待決事項見 [docs/PLAN.md](docs/PLAN.md)。 API 的用法見 [docs/API.md](docs/API.md)。

## 設計總覽

這一節說明 AIHub 怎麼運作。圖中**實線方塊是已實作的部分，虛線方塊是規劃中的設計**；內文也會分別標明。規劃中的部分是提案，細節可能調整。

| 主題 | 狀態 |
| --- | --- |
| CAFECA 登入、API 金鑰 | 已實作 |
| 指定模型呼叫（Anthropic），OpenAI 相容與 Anthropic 原生兩種介面 | 已實作 |
| 以 Solana 上的 USDC 付費 | 已實作（devnet）；2026-12-14 決定取消 |
| 以 BorgChain 的 BOLT 付費，AI 代理可用純 API 自行儲值 | 規劃中 |
| 預付額度、依用量扣款 | 已實作 |
| 不指定模型，由 AIHub 選擇 | 規劃中 |
| 月費方案與加值服務（知識經驗：每次呼叫累積成可下載的訓練資料） | 已實作 |
| 記憶、知識庫、技能、工具，以及匯出 | 不在本專案，由外部專案提供 |

### 系統架構

![AIHub 系統架構：你的程式、外部專案與瀏覽器經 web 進入，gateway 驗證金鑰、計費並轉發到上游模型；chain-worker 處理 Solana 上的 USDC 入金](docs/images/architecture.svg)

AIHub 只做模型集成與計費。知識庫、記憶、技能、工具是獨立的外部專案，和你的程式一樣以 API 金鑰呼叫 AIHub。

- **web** 是唯一對外的服務：提供主控台，並把 `/v1/*` 的 API 請求以串流方式轉發到 gateway。
- **gateway** 驗證 API 金鑰、預扣額度、呼叫上游、依實際用量結算。上游金鑰只存在這裡，你的 AIHub 金鑰不會送到上游。
- **chain-worker** 負責鏈上的事：替你建立入金位址、把入金歸集到金庫錢包、依鏈上事件入帳。它持有的操作金鑰只能付交易費，沒有資金控制權。
- **登入**不經過 CAFECA 的伺服器：你在 CAFECA 錢包以 Passkey 簽署，AIHub 以公開 RPC 向鏈上的身分合約驗證。

### 呼叫流程

![一次 API 呼叫的流程：驗證金鑰、決定模型、預扣額度、呼叫上游、結算](docs/images/call-flow.svg)

**指定模型（已實作）。** 在 `model` 填入模型名稱，AIHub 就用那個模型，不做任何替換。可用的模型與價格見 `GET /v1/models`。

```bash
curl https://<專案網域>/v1/chat/completions \
  -H "Authorization: Bearer sk-aihub-…" -H "Content-Type: application/json" \
  -d '{"model": "anthropic/claude-sonnet-5-5", "max_tokens": 1024,
       "messages": [{"role": "user", "content": "你好"}]}'
```

**不指定模型（規劃中）。** 把 `model` 填成 `auto`，由 AIHub 依你的偏好與這次請求的特徵選模型；選擇方式見下方「選擇合適的模型」。偏好可以寫在模型名稱裡，逐次覆寫金鑰的預設值：

```bash
curl https://<專案網域>/v1/chat/completions \
  -H "Authorization: Bearer sk-aihub-…" -H "Content-Type: application/json" \
  -d '{"model": "auto:economy", "messages": [{"role": "user", "content": "把這句話翻成英文：你好"}]}'
```

| `model` 的值 | 行為 |
| --- | --- |
| `anthropic/claude-sonnet-5-5` 等具體名稱 | 使用指定的模型 |
| `auto` | 依金鑰設定的預設偏好選擇 |
| `auto:economy`、`auto:balanced`、`auto:quality` | 依這次指定的偏好選擇 |

回應的 `model` 欄位與 `x-aihub-model` 標頭會標示實際使用的模型，費用依該模型的原價計算。目前尚未實作 `auto`，`model` 省略或填不存在的名稱會回 404。

兩種情況的其餘步驟相同：預扣額度時以「估計的輸入加上 `max_tokens` 全部用完」為成本上限，額度不夠就回 402、不呼叫上游；上游回錯誤時不收費並退回預扣。

### 付費方式

![以 Solana 上的 USDC 付費：取得入金位址、轉入 USDC、歸集到金庫錢包、最終確認後入帳](docs/images/payment-flow.svg)

只接受 **Solana 上的 USDC**。每個帳號有一個專屬的入金位址，可以重複使用；它由你的 CAFECA 身分地址衍生，沒有私鑰，裡面的資金只能被轉到平台的金庫錢包。

1. 在主控台按「取得入金位址」。
2. 從你的錢包或交易所把 USDC 轉到這個位址。
3. chain-worker 把它歸集到金庫錢包。交易在鏈上最終確認後入帳，通常一到兩分鐘。

入帳金額扣除 5% 手續費後成為可用額度。最低儲值 100 USDC，未達門檻的金額會保留在入金位址上，累積足額後一併入帳。額度不可退款、不可提領。細節見下方「Solana 入金」。

### 以 BOLT 付費與 AI 代理自行儲值（規劃中）

> 2026-12-14 決定：取消 USDC 與 Solana，改收 BorgChain 的原生幣 **BOLT**。這一節是定案的設計，尚未實作；上面的「付費方式」與下方的「Solana 入金」描述的是目前的程式，實作後會一併改寫。完整設計見 [docs/PLAN.md](docs/PLAN.md) 第 7 節，介面見 [docs/API.md](docs/API.md) 的「儲值」。

- **一筆交易完成入金。** 呼叫 BorgChain 上的入金合約 `deposit(account, minUsdMicro)` 並附上 BOLT；合約依牌價折算成美元，BOLT 在同一筆交易轉入金庫。沒有每人的入金位址，也沒有歸集。
- **牌價寫在合約裡。** 由管理者更新，有效期限 7 天，單次調幅上限 ±20%。入帳額度 = BOLT 數量 × 牌價 ×（1 − 5%）。
- **規則不變。** 手續費 5%、最低儲值折合 100 USD、額度不可退款與提領；額度仍以美元計，BOLT 之後的漲跌不影響已入帳的額度。入金沒有上限，也不限帳號。
- **後端不持有鏈上金鑰。** chain-worker 只讀取合約事件並入帳。金庫與管理者使用 CAFECA 的多人共同控制帳戶。

AI 代理不需要瀏覽器就能自己儲值並使用：

1. 人以 CAFECA 登入主控台，建立一把 AIHub 金鑰交給代理（只需要一次）。
2. 代理呼叫 `POST /v1/deposit/quote` 取得報價與未簽署的交易。
3. 代理以自己的 BorgChain 金鑰簽署，直接送到 BorgChain 的 RPC。AIHub 不經手這把金鑰。
4. 代理以 `GET /v1/deposits/{tx_hash}` 等到 `credited`，就可以呼叫模型。
5. 之後額度不足時，模型呼叫回 402 並附上儲值資訊，代理重複第 2 至 4 步。

瀏覽器錢包（MetaMask 等）走同一個合約，由儲值頁代為組交易。

### 計費方式

採**預付額度**：先儲值，每次呼叫依實際用量從額度扣除，額度用完就不能再呼叫，儲值後即可繼續。沒有帳單、週期或信用額度。

![預付額度的計費方式：儲值成為額度，每次呼叫依實際用量扣除](docs/images/billing.svg)

| 項目 | 規則 |
| --- | --- |
| 手續費 | 儲值金額的 5%，只在儲值時收一次：轉入 100 USDC，入帳 95 USD 額度 |
| 用量 | 照上游原價，不加成。各模型的價格見 `GET /v1/models` |
| 預扣 | 呼叫前以「估計的輸入加上 `max_tokens` 全部用完」為成本上限，從額度暫時保留；額度不夠回 402，不呼叫上游 |
| 結算 | 呼叫結束後依上游回報的實際用量扣除，退回多保留的部分 |
| 不收費的情況 | 上游回錯誤、連不上上游 |
| 中途取消 | 串流中途斷線仍以完整回應計費，因為上游只在結尾回報用量 |
| 金鑰上限 | 每把 API 金鑰可以另外設定累計花費上限，超過回 403 |
| 查詢 | 主控台顯示餘額與最近用量；`GET /v1/key` 回傳餘額 |

### 選擇合適的模型

![未指定模型時如何選擇：依偏好與請求特徵判定複雜度，查表得出模型](docs/images/model-routing.svg)

規劃中。`model` 為 `auto` 時，AIHub 用兩項資訊查表：

**偏好**由你決定，表示你願意為品質付多少。

| 偏好 | 含意 |
| --- | --- |
| `economy` 省錢 | 能用便宜的模型就用便宜的 |
| `balanced` 均衡 | 預設值 |
| `quality` 品質 | 寧可多花錢也要較好的結果 |

**複雜度**由 AIHub 依請求的形式判定，不讀取也不分析內容。初版規則草案：

| 複雜度 | 條件 |
| --- | --- |
| 簡單 | 估計輸入少於 2,000 token、沒有圖片與工具、`max_tokens` 不超過 1,024 |
| 複雜 | 估計輸入超過 50,000 token，或要求深入推理，或 `max_tokens` 超過 16,000，或帶有 8 個以上的工具 |
| 一般 | 其餘情況 |

查表得到的模型若超出剩餘額度所能負擔的範圍，會改用同一列中較便宜的模型；所選模型暫時無法使用時，改用下一順位。

這套規則的限制要說清楚：它只看得到請求的長度與形式，看不出問題本身的難度。一個很短但很難的問題會被判為簡單。你清楚需要哪個模型時，直接指定最可靠；`auto` 適合用量大、請求形態多樣、想壓低平均成本的情況。規則與對照表會和模型目錄一樣放在程式碼裡，隨版本調整。

### 月費方案與加值服務

規劃中。模型呼叫一律按量計費；訂閱**月費方案**的使用者可以使用**加值服務**，每一項預設關閉，由使用者自行決定是否開啟。月費每 30 天從可用額度扣一次，金額尚未定價。

目前的加值服務是**知識經驗**：開啟後，每一次成功的呼叫都會把輸入與輸出整理成一筆知識經驗，累積成屬於使用者自己的訓練資料。

- 照常呼叫 API 就會累積，不用另外蒐集與清理對話。
- 可以在主控台下載，格式是能直接用於微調的 JSONL；也可以逐筆或全部刪除。
- 知識經驗跟著帳號，不跟著某一個模型；換模型或換供應商，累積的資料都還在。

這是 AIHub 範圍內唯一會保存呼叫內容的功能，而且只在使用者訂閱並開啟後才保存：它把經過的請求與回應原樣留存供下載，不解析、不檢索，也不會在之後的呼叫中自動帶入。需要檢索與運用這些內容的功能（知識庫、記憶）仍由外部專案負責。沒有開啟的帳號，AIHub 不保存請求與回應的內容。對使用者的說明見 [docs/API.md](docs/API.md) 的「月費方案與加值服務」。

### 記憶、知識庫、技能與工具

**這些功能不在 AIHub 裡。** AIHub 的程式碼只處理兩件事：集成各家模型，以及計費。記憶、知識庫、技能、工具由獨立的外部專案提供（例如知識庫由 Unimatrix 負責），各有自己的 repo、部署與資料庫。

![知識庫、記憶、技能與工具由外部專案提供，透過 API 金鑰使用 AIHub 的模型](docs/images/external-projects.svg)

| | AIHub | 外部專案 |
| --- | --- | --- |
| 負責 | 登入與金鑰、模型呼叫、選擇模型、計量、付費與結算 | 知識庫、記憶、技能、代管的工具執行，以及這些資料的匯出與匯入 |
| 保存的資料 | 帳號、金鑰、用量與帳務；使用者開啟知識經驗後，另保存其呼叫內容（加密） | 使用者的文件、記憶與設定 |
| 彼此的關係 | 不知道外部專案的存在，只看到帶著金鑰的請求 | 需要模型時，和任何使用者一樣以 API 金鑰呼叫 AIHub |

這樣切割的理由：AIHub 掌管金流與上游金鑰，程式碼越少越容易審查；知識庫與記憶需要解析文件、建立索引、在呼叫時組裝上下文，和轉發與計費是不同性質的工作，放在一起會互相牽制；兩邊也能各自選擇技術、各自發版。

外部專案與 AIHub 之間只有公開的 API，沒有私下的介面：

1. **你的程式向外部專案取得內容**：檢索知識、讀寫記憶、取得技能與工具的定義。
2. **外部專案自己需要模型時**（例如替文件做摘要、從對話萃取記憶），以它自己的 AIHub 金鑰呼叫，費用記在它的帳號。
3. **你的程式把取得的內容放進請求，直接呼叫 AIHub**。模型要使用工具時，`/v1/messages` 會把工具呼叫原樣交回，由你的程式或外部專案執行後再把結果送回；AIHub 不代為執行任何工具。

記憶與知識庫的匯出由保存它們的外部專案提供，不經過 AIHub。

AIHub 這一側為此還需要補上一項，屬於模型集成的範圍：用量如何區分到終端使用者，讓外部專案能向自己的使用者分攤費用，做法待決。（工具呼叫已在兩個介面都支援，且同一段對話可以換模型。）

## 專案結構

| 路徑 | 內容 | 狀態 |
| --- | --- | --- |
| `apps/gateway` | 對外 API（Hono）：`/v1/chat/completions`、`/v1/messages`、`/v1/models`、`/v1/key` | Anthropic 已接上 |
| `apps/web` | 主控台（Next.js）：登入、總覽、儲值、API 金鑰、用量、模型與價格、API 文件；並把 `/v1/*` 轉發到 gateway | 已實作 |
| `packages/auth` | Sign in with CAFECA 驗證、nonce／session／金鑰工具 | 已實作 |
| `apps/chain-worker` | Solana 入金：建立金庫代幣帳戶、歸集、依鏈上事件入帳 | 已實作 |
| `programs/aihub-deposit` | Solana 鏈上程式（Anchor）：金庫 PDA 與歸集 | 已實作，未審計 |
| `programs/aihub-deposit-tests` | 程式測試（Rust，在 LiteSVM 執行編譯後的程式） | 15 個測試 |
| `packages/solana` | 自行實作的 Solana 用戶端（base58、PDA 衍生、交易簽署、JSON-RPC）與入金程式的指令、事件解碼；不依賴第三方 Solana 套件 | 已實作 |
| `contracts/` | BorgChain 上的入金合約 `AIHubDeposit`（Solidity）、編譯產物（`out/`）與測試 | 已實作，未審計、未部署 |
| `packages/db` | Drizzle schema 與 migration | 初版 schema |
| `packages/billing` | 儲值手續費與門檻、依價格級距計算成本 | 已實作 |
| `packages/providers` | 上游轉接：OpenAI ↔ Anthropic 轉換、Anthropic 原生直通、OpenAI 相容上游的直通與用量解析 | 已實作 |
| `deploy/` | 本機開發用的 compose 檔 | |
| `docs/brand/` | 標誌：完整標誌（`aihub-logo.svg`）、圖形（`aihub-mark.svg`）、簡化的網站圖示（`aihub-icon.svg`） | |
| `docs/images/` | README 的示意圖；以 `python3 docs/images/src/build.py` 重新產生 | |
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
| `pnpm contracts:build` | 修改 `contracts/src/AIHubDeposit.sol` 後重新產生 `contracts/out/` |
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
- **上游金鑰**在後臺的「供應商與模型」頁設定，加密後存進資料庫。加密用的主金鑰 `AIHUB_SECRET_KEY` 在 compose 檔寫成 `${CALOUD_GEN_JWT_SECRET}`，由 Caloud 在第一次部署時自動產生並注入 web 與 gateway，不需要手動設定，也沒有人經手。它不進資料庫，所以資料庫或備份外洩時拿不到上游金鑰；但它無法防護主機或容器本身被入侵。主金鑰若改變，已存的上游金鑰會解不開：後臺會標示「金鑰無法解開」，重新輸入即可。知識經驗的內容與系統內部金鑰也由這把主金鑰以不同用途導出各自的金鑰；**主金鑰若改變，已保存的知識經驗會無法解開**，所以務必在 Caloud 之外另行備份它的值。
- 本機開發在 `.env` 自行設定 `AIHUB_SECRET_KEY`：剛好 32 位元組的十六進位或 base64 會直接使用；其他至少 32 個字元的字串以 HKDF-SHA256 導出。
- `ANTHROPIC_API_KEY` 仍可使用：後臺沒有設定 Anthropic 的金鑰時，沿用這個變數。供應商沒有金鑰時，它的模型回 503。
- 選填 `AIHUB_ADMIN_ACCOUNTS`：可在主控台手動調整額度的管理者帳號（CAFECA 身分地址，逗號分隔）。入金功能上線前靠它加測試額度。
- **必須在 Caloud 專案變數設定 `AIHUB_PUBLIC_ORIGIN`**（例如 `https://aihub.example`）。CAFECA 登入簽章會綁定這個網址，它必須與瀏覽器網址列完全相同（含 `https://`，不含結尾斜線），否則無法登入。
- 其他機密（Solana 操作金鑰）在 Caloud 專案的秘密變數設定。

本機要模擬 Caloud 的啟動方式：

```bash
CALOUD_DB_PASSWORD=dev docker compose --project-directory . -f .caloud/compose.yml up --build
```

## 主控台

| 路徑 | 內容 | 需要登入 |
| --- | --- | --- |
| `/` | 首頁與登入 | 否 |
| `/dashboard` | 總覽：餘額、本月花費與請求數、最近的請求 | 是 |
| `/deposit` | 儲值與優惠券：入金位址、規則、入金紀錄；兌換優惠券、我的優惠點數 | 是 |
| `/keys` | API 金鑰：建立（可設累計花費上限）、已花費、撤銷 | 是 |
| `/usage` | 用量：依期間、金鑰、模型、狀態篩選；每日花費；請求紀錄；匯出 CSV | 是 |
| `/models` | 目前開放的模型與價格 | 否 |
| `/docs` | API 文件，由 [docs/API.md](docs/API.md) 在建置時產生 | 否 |
| `/plan` | 方案與加值服務：訂閱、取消、恢復續訂；知識經驗開關 | 是 |
| `/knowledge` | 知識經驗：統計、下載（JSONL，可依期間、模型、金鑰篩選）、逐筆或全部刪除 | 是 |
| `/admin` | 後臺的營運總覽：使用者數、全站額度、今日成本、本月手續費收入、系統狀態、需要留意的事項 | 管理者 |
| `/admin/usage` | 全站用量統計：依模型、用量最高的使用者、請求紀錄 | 管理者 |
| `/admin/providers` | 供應商與模型：設定七家上游的金鑰（只顯示末四碼）、測試連線、啟用或停用；模型的開關、新增與改價；異動紀錄 | 管理者 |
| `/admin/coupons` | 優惠券：建立（代碼可自動產生、點數、次數上限、兌換截止、點數期限）、停用；點數的發出、使用、未使用與失效統計；兌換紀錄 | 管理者 |
| `/admin/finance` | 成本與收入：本月金流與估算毛利、估算參數（換匯成本率、每月硬體成本）、以 AI 重新估算、每月收入與成本圖、每月明細（含扣款差異）、內部服務成本、依模型的上游成本；匯出 CSV | 管理者 |
| `/admin/internal` | 內部服務金鑰：建立（完整金鑰只顯示一次）、每月預算、停用；本月內部成本與占比、依模型拆解 | 管理者 |
| `/admin/users` | 使用者列表與搜尋；個別使用者頁可手動調整額度、停用或恢復帳號 | 管理者 |
| `/admin/ledger` | 鏈上設定、待入帳的入金位址、入金紀錄與帳本的對帳、帳本分錄 | 管理者 |

- 外觀有深色與淺色，預設跟隨系統設定，頁首的按鈕可以切換，選擇記在瀏覽器。配色定義在 `apps/web/src/app/globals.css` 的 CSS 變數。
- 手機上導覽改為底部分頁列，四欄以上的表格改成逐筆的清單。
- `docs/API.md` 在 `pnpm dev`、`build`、`typecheck` 之前由 `apps/web/scripts/gen-docs.mjs` 轉成 `apps/web/src/generated/api-doc.ts`（不提交）。修改 API 文件只要改 `docs/API.md`。
- 統計以台北時間切日。

後臺只開放給 `AIHUB_ADMIN_ACCOUNTS` 裡的帳號，其他人看到的是 404。每一頁與每一支後臺 API 都各自檢查權限；管理者的操作（調整額度、停用帳號）會在 web 的記錄中留下一行 `admin_action`。停用帳號後，該帳號的 API 金鑰與登入立即失效，餘額與紀錄保留。

設計稿的頁面都已實作，與設計稿的差異見 [docs/PLAN.md](docs/PLAN.md) 第 15 節。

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

對呼叫端的完整說明（端點、參數、錯誤碼）在 [docs/API.md](docs/API.md)，它是 API 行為的單一來源，網站的「API 文件」頁由它產生。這一節只記錄實作上的重點。

```bash
curl https://<專案網域>/v1/chat/completions \
  -H "Authorization: Bearer sk-aihub-…" -H "Content-Type: application/json" \
  -d '{"model": "anthropic/claude-haiku-5-5", "max_tokens": 1024, "messages": [{"role": "user", "content": "你好"}]}'
```

- 上游有七家：Anthropic、OpenAI、Google Gemini、xAI Grok、DeepSeek、Qwen（QwenCloud，API 沿用 DashScope 的端點）、Moonshot Kimi。不接 OpenRouter 這類聚合服務。供應商由 migration 建立，後臺不能新增供應商或改上游網址。
- 供應商、模型與價格存在資料庫（`providers`、`models`），由後臺「供應商與模型」頁管理；閘道每 15 秒重讀一次，異動不必重新部署。`GET /v1/models` 只列出可呼叫的模型：供應商與模型都啟用，且供應商有金鑰。
- **Anthropic 的模型**：`/v1/chat/completions` 會把請求轉成 Messages 格式（`packages/providers/src/anthropic.ts`）。支援文字與圖片輸入、system 訊息、`stop`、`max_tokens`、串流、工具呼叫（含平行呼叫與舊版 functions）、`response_format`（`json_schema` 轉成 `output_config.format`）；思考內容以 `reasoning`／`reasoning_details` 對外提供，帶回後還原成帶簽章的 thinking 區塊。`temperature` 等取樣參數不轉發，因為 Claude 5.5 系列不接受。
- **其他六家**都提供 OpenAI 相容端點，請求大致原樣轉發（`packages/providers/src/compat.ts`、`apps/gateway/src/compat.ts`），換模型代號、補上輸出上限，串流時一律向上游要用量。
- **OpenAI 的工具呼叫**走 Responses API（`packages/providers/src/responses.ts`）：GPT-6 系列在 Chat Completions 不接受工具呼叫。無狀態（`store: false`），加密的思考內容放在 `reasoning_details` 往返。
- **跨供應商互通**（`packages/providers/src/interop.ts`）：同一段對話換模型時，別家的工具呼叫 ID、工具名稱、思考簽章（Gemini 的 `thought_signature`、Claude 的 thinking 簽章）、`reasoning_content` 會整理成目標上游接受的格式；全部是無狀態、可重現的轉換。
- **模型能力**（`models.capabilities`，後臺「供應商與模型」可編輯）：能不能呼叫工具、能不能強制呼叫（`any`／`required`／`auto`）、能不能平行呼叫、結構化輸出支援到哪（`json_schema`／`json_object`／`none`）、會不會思考。閘道依此降級 `tool_choice` 與 `response_format`，`/v1/models` 依此列出 `supported_parameters`。Anthropic 的設定以真實請求確認；其他供應商依官方文件預設，啟用前請以真實金鑰核對。
- 會讓上游另外計價的選項一律回 400：`service_tier`、上游代為執行的搜尋與內建工具、語音輸出、`n > 1`。
- 用量解析涵蓋各家的差異：快取命中的欄位（`prompt_tokens_details.cached_tokens` 或 DeepSeek 的 `prompt_cache_hit_tokens`）；有些上游的 `completion_tokens` 不含思考 token，這時以 `total_tokens` 補上。串流正常結束但上游沒回報用量時，以估算值入帳，請求紀錄的錯誤碼欄位記為 `usage_estimated`。
- 結束原因（`requests.finish_reason`，migration 0014）：各家的 stop_reason／finish_reason／status 統一成 `stop`、`length`、`tool_calls`、`content_filter`，另外標出兩種異常：`empty`（正常結束卻沒有任何文字或工具呼叫，Claude 在工具結果之後偶爾會這樣）與 `length_empty`（輸出上限被思考用完）。請求紀錄以警告色標示「空回應」「已截斷」「上限用完、沒有內容」「拒絕回答」；後臺用量統計可篩選「完成但結束異常」並計數（`packages/providers/src/finish.ts`）。
- 沒指定 `max_tokens` 時預設 16,000。思考 token 算在輸出與上限內，設太小回應容易被截斷。
- 價格模型的限制：一個模型只有一張依提示長度分級的價目表。DeepSeek 分尖峰與離峰，目錄登錄的是尖峰價；Qwen 部分模型的思考模式輸出價不同，這類模型沒有放進初始目錄。

### 月費方案與知識經驗

- `subscriptions`（每帳號一列）、`plan_charges`（每次扣款）、`knowledge_items`（migration `0009`）；帳本類型 `plan_fee`。月費存在 `settings.plan_fee_usd`（初始 20.00 USD，參考 Claude Pro 的月費），後臺「成本與收入」頁可改，只影響之後的扣款。
- 訂閱時以帳號鎖檢查可用額度並扣第一期，優惠點數優先（與用量相同的「先到期先用」）；之後由 gateway 每 5 分鐘的排程續扣。額度不足標記逾期並持續重試，逾期 30 天或已取消且到期則標記失效（`lapsed_at`）。
- 保存知識經驗的條件：使用者方案有效且開啟知識經驗，或內部服務金鑰（一律保存）。只有成功（status ok）的呼叫；串流在閘道內組回完整回覆。`findActiveApiKey` 一併回傳 `captureKnowledge`。
- 內容先 gzip 再以 AES-256-GCM 加密，金鑰由主金鑰以 HKDF 導出（用途 `knowledge`），AAD 是紀錄 id；列表用的摘要另外加密。內嵌的二進位資料以佔位字串取代，單筆超過 8 MB 不保存。內容暫存於 PostgreSQL；量大後再移到物件儲存。
- 下載是即時串流產生的 JSONL，由舊到新分批解密；解不開的紀錄以一行錯誤標示。使用者只能存取自己的紀錄，內部金鑰的紀錄由管理者在內部服務金鑰頁下載。
- 方案失效滿 365 天後，排程刪除該帳號的知識經驗；使用者也可以隨時逐筆或全部刪除。平臺不使用這些資料。

### 成本與收入

- 用量照上游原價扣款，收入只有儲值手續費。毛利 = 手續費收入 − 換匯成本（估）− 硬體成本（估）− 優惠點數成本（`requests.points_micro`）。內部服務成本另列，不計入毛利。
- 換匯成本率與每月硬體成本是估算值，存在 `settings` 資料表，後臺可改；修改後所有月份以新參數重算。
- 「以 AI 重新估算」：web 以系統內部金鑰（由主金鑰與用途以 HMAC 導出，資料庫只存雜湊，在內部服務金鑰頁顯示為「AI 成本估算（系統）」）呼叫自己的閘道，把近三個月的入金與上游成本、資料庫大小和管理者的補充說明送給所選模型；結果存在 `finance_estimates`，管理者核對後套用或放棄。
- 扣款差異 = 帳本中某月請求的預扣加結算 − 這些請求的上游成本，正常為 0，用來發現計量或結算的錯誤。

### 優惠券與優惠點數

- `coupons` 是優惠券，`coupon_grants` 是每次兌換得到的點數（每個帳號每張優惠券一筆，唯一索引保證只能兌換一次）。兌換時鎖住優惠券列檢查次數上限，並寫一筆 `coupon` 分錄，所以可用額度直接包含點數，預扣與餘額檢查不必另外處理。
- 點數期限：兌換後起算天數、固定到期日，或不設期限。日期以台北時間的當天結束為準。點數與期限建立後不能修改，只能停用。
- 扣款順序：結算時把實際成本分配給「請求開始時仍有效」的點數，到期日近的先用，不到期的最後；分配到點數的金額記在請求的 `points_micro`，其餘由儲值額度支付。這個數字是「優惠點數成本」，第 6 批的毛利估算會用到。
- 到期：點數一過到期時間就從可用額度扣除（`getBalanceMicro` 減去已過期但尚未處理的剩餘點數），不必等排程。gateway 每 5 分鐘把到期的剩餘點數寫成 `coupon_expire` 分錄；該帳號還有到期前開始、尚未結算的請求時先跳過，讓那些請求仍可用到這些點數。
- 兌換 API 每個帳號 10 分鐘內最多嘗試 10 次，防止猜代碼。這個限制存在 web 程序的記憶體裡，web 只有一個實例時有效。
- 自動產生的代碼是 10 個字元，不含容易混淆的 0、O、1、I、L。

### 內部服務金鑰

給公司內部服務（例如 Unimatrix）使用的金鑰，由管理者在 `/admin/internal` 建立，格式為 `sk-aihub-int-` 加 43 個字元。

- 存在 `internal_keys` 資料表，不屬於任何使用者。請求紀錄的 `account` 為 null、`internal_key_id` 指向這把金鑰（資料表有 CHECK 約束，兩者恰有其一）。
- 不扣任何帳號的額度、不寫帳本；改以每月預算檢查：同一把金鑰的請求以 advisory lock 排隊，本月已結算的成本加上進行中請求的預扣額，不能超過預算，否則回 403 `budget_exceeded`。月份以台北時間切分，下個月自動恢復。
- 上游成本由平臺負擔，照上游原價記錄。後臺「用量統計」預設只看使用者的請求，可切換為內部服務或全部；營運總覽的今日成本與近 7 日圖表不含內部服務。
- 停用後不能恢復；預算可以隨時調整。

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
- 歷史訊息裡別家模型的工具呼叫 ID 不合格式時會換成合格的 ID；其餘照 Anthropic 的行為（例如 Opus／Sonnet／Fable 不接受強制呼叫工具，會回 400）。
- `count_tokens` 不計費。

計費方式：

1. 呼叫前以「估計的輸入 token + `max_tokens` 全部用完」算出成本上限，從額度預扣；不足回 402。
2. 呼叫後依上游回報的實際用量、以上游原價結算，退回差額。
3. 上游回錯誤（4xx／5xx、連不上）不收費。
4. 串流時若呼叫端中途斷線，AIHub 仍會把上游回應讀完再結算，所以**中途取消的請求仍以完整回應計費**。原因是上游只在串流結尾回報輸出 token（含不顯示的思考 token），中途放棄就無從得知實際成本。
5. gateway 異常中止而停在「進行中」的請求，30 分鐘後自動全額退回預扣。

每筆呼叫在帳本留下兩筆分錄（預扣、結算），餘額一律由帳本加總而來。目前只記錄模型、token 數、成本與延遲。

## BorgChain 入金合約

改收 BOLT 的第一步（[docs/PLAN.md](docs/PLAN.md) 第 7、16 節）。合約已實作並有測試，**尚未審計、尚未部署**；後端、API 與主控台還沒有接上，目前的入金流程仍是下一節的 Solana 版。

- 原始碼 `contracts/src/AIHubDeposit.sol`，以 solc 0.8.30 編譯（與 BorgChain 的合約同版），不依賴任何合約函式庫。
- 編譯產物放在版本控管裡：`contracts/out/AIHubDeposit.json`（ABI 與位元組碼）與 `contracts/out/AIHubDeposit.ts`（TypeScript 用的 ABI）。改了合約之後執行 `pnpm contracts:build`；產物與原始碼不一致時 `pnpm test` 會失敗。
- 測試 `contracts/test/AIHubDeposit.test.ts`（36 個）在行程內的 EVM 執行，不需要節點：`pnpm --filter @aihub/contracts test`。

| 規則 | 值 |
| --- | --- |
| 入金 | `deposit(account, minUsdMicro)` 並附上 BOLT；折算金額 = BOLT × 牌價，無條件捨去到 micro-USD；BOLT 在同一筆交易轉給金庫 |
| 拒絕的情況 | 暫停、牌價過期或尚未設定、低於最低儲值、低於 `minUsdMicro`、金庫拒收、不帶資料的直接轉帳 |
| 牌價 | 有效期限最長 7 天。牌價管理者單次最多調整 ±20%，兩次改動至少相隔一天；管理者不受限 |
| 金庫 | 變更位址要等 48 小時，可取消 |
| 管理權 | 兩段式移交，被提名者接受後才生效 |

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

