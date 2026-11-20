# AIHub 規劃草案 v0.3

> 狀態：討論中（2026-11-20）。標示「待決」的項目尚未定案。
> v0.3 變更：不要求實名、排除 AI 子錢包、手續費 5%、多簽建議、repo 定案、部署於 Caloud。

## 1. 產品定位

AIHub 是類似 OpenRouter 的 AI 聚合閘道：使用者以一把 AIHub API Key 呼叫多家 AI 模型，以 CAFECA 數位身分登入，並以 Solana 鏈上的 USDT / USDC 儲值使用額度，按實際用量扣款。

## 2. 已確認的決策

| 項目 | 決策 |
| --- | --- |
| 登入 | Sign in with CAFECA（EIP-712 `SignIn` + ERC-1271 驗證），帳號主鍵為身分合約地址 `account`；不要求實名；AI 子錢包不可登入 |
| 儲值幣別／鏈 | USDT、USDC；Solana（第一版僅此一條） |
| 收款方式 | 每位使用者專屬入金位址，由自寫 Solana 程式的 PDA 衍生，無每人私鑰 |
| 收費模式 | 仿 OpenRouter：token 照上游原價，儲值時收 5% 手續費 |
| 儲值政策 | 穩定幣 1:1 美元入帳；不可退款、不可提領；最低儲值 100 USD |
| 上游 | 第一版接 OpenAI、Anthropic、Google |
| 技術棧 | TypeScript 全端（Next.js + Node 閘道 + PostgreSQL），加上 Rust／Anchor 的入金程式，單一 monorepo |
| Git | `github.com/CAFECA-IO/AIHub`，私有 |
| 部署 | Caloud（`CAFECA-IO/Caloud`） |

## 3. 系統架構

```
使用者 App / SDK ──(AIHub API Key)──▶ gateway ──▶ OpenAI / Anthropic / Google
                                        │
瀏覽器 ──(Sign in with CAFECA)──▶ web ──┤──(eth_call 驗章)──▶ Boltchain RPC
                                        ▼
                                   PostgreSQL + Redis
                                        ▲
                chain-worker ──(監聽、送出 sweep)──▶ Solana：aihub-deposit 程式 ──▶ 金庫（多簽）
```

Monorepo 結構（pnpm workspace）。工具版本對齊 `CAFECA-IO/cafeca`：Node 24、Next.js 16、React 19、Tailwind 4、viem。

| 路徑 | 職責 |
| --- | --- |
| `apps/web` | Next.js 主控台：登入、API Key 管理、儲值頁、用量與帳單 |
| `apps/gateway` | 對外 API：驗 Key、路由、串流轉發、計量扣款 |
| `apps/chain-worker` | Solana 入金監聽、送出歸集交易、依事件入帳 |
| `programs/aihub-deposit` | Solana 鏈上程式（Anchor）：入金金庫 PDA 與歸集 |
| `packages/db` | Schema 與 migration（Drizzle） |
| `packages/providers` | 三家上游的轉接器與模型／價格表 |
| `packages/billing` | 帳本、預扣／結算邏輯 |
| `packages/auth` | CAFECA 登入驗證與 session |

## 4. 登入（Sign in with CAFECA）

依 `CAFECA-IO/cafeca` 的第三方串接規格，不需向 CAFECA 註冊或申請 client ID：

1. 後端產生一次性 nonce（綁定瀏覽器 session、5 分鐘有效、用過即作廢）。
2. 前端以 `cafeca-connect.js` 開啟錢包。桌機用 popup，行動裝置用 redirect，跨裝置用 QR code（post 模式）。
3. 使用者以 Passkey 簽署 EIP-712 `SignIn` 訊息，內容綁定 AIHub 的網域與 nonce。
4. 後端以 `cafeca-verify.ts`（僅依賴 viem）檢查網域、nonce、chainId、到期時間，再以公開 RPC 呼叫 `account.isValidSignature`，回傳 `0x1626ba7e` 即通過，建立 AIHub 自己的 session。

設計要點：

- 帳號主鍵用 `account`（身分合約地址），換裝置或恢復後不變。`handle` 只用於顯示，不作主鍵。
- 一律呼叫 `isValidSignature`，不自行解析簽章（CAFECA 上線前會加上 ERC-7739 包裝，格式會變）。
- `recoveryPending` 為真時，暫停建立 API Key 等敏感操作。
- CAFECA 身分是 Boltchain 上的 EVM 智能帳戶，與 Solana 無關。儲值時使用者可從任何 Solana 錢包或交易所轉入，額度依入金位址入帳，不看付款人。

- 不要求實名等級：登入與儲值都不檢查 `kyc_level`，也不請求任何實名資料，`claims` 只要求 `handle`。
- AI 子錢包不可登入。因為不檢查實名，改用兩道鏈上檢查排除：(1) 簽章前 20 bytes 的 validator 必須是 KeyringValidator（AI 子錢包的簽章來自 ChannelValidator）；(2) `ChannelManager.parentOf(account)` 必須為零位址（非零代表它是某人的通道帳戶）。合約位址取自錢包的 `/.well-known/cafeca-configuration`，實作時需確認其中包含 ChannelManager。

**風險**：CAFECA 目前部署在 Boltchain 測試網（chainId 8018），AIHub 正式上線時程受 CAFECA 錢包正式網域與主網時程牽動。

## 5. API 閘道

- 端點：`POST /v1/chat/completions`（含 SSE 串流）、`GET /v1/models`。之後擴充 embeddings、圖像、Anthropic Messages 相容端點。
- 模型命名採 `provider/model`，與 OpenRouter 習慣一致，既有 SDK 改 base URL 即可使用。
- API Key：格式 `sk-aihub-…`，只在建立時顯示一次，資料庫只存雜湊；每把 Key 可設額度上限、速率限制、可停用。
- 上游金鑰以主金鑰加密後存入資料庫（Caloud 上沒有雲端 KMS，主金鑰由環境變數注入）；支援同模型多把上游金鑰的備援與重試。
- 用量以上游回傳的 usage 為準；串流中斷時以已送出的 token 估算結算。

**待確認**：三家上游的商業條款是否允許轉售 API 存取，需逐家確認（可能要另簽協議或走雲端經銷管道）。

## 6. 額度與計費

- 記帳單位為 micro-USD 整數（1 USD = 1,000,000）。Solana 上 USDT、USDC 皆為 6 位小數，鏈上最小單位 1:1 對應。
- Token 價格照上游原價，不加成。營收來自儲值手續費：入帳額度 = 入金金額 ×（1 − 費率），手續費另記一筆分錄。
- 帳本採只增不改的分錄（deposit / fee / reserve / settle / adjust），餘額由分錄彙總，可隨時與鏈上事件對帳。
- 請求流程：依 `max_tokens` 預扣上限 → 轉發 → 依實際用量結算、退回差額。餘額不足回 402。
- 額度不可退款、不可提領，需在服務條款與儲值頁明示。

手續費 5%，由入金內扣：轉入 100 USD 入帳 95 USD 額度。100 USD 門檻以內扣前的入金金額計算。費率存在後端設定中，調整時只影響之後的入金。

## 7. Solana 入金程式（`aihub-deposit`）

### 帳戶

| 帳戶 | 種子 | 內容 |
| --- | --- | --- |
| Config | `["config"]` | 管理者（多簽）、金庫位址、允許的 mint（USDT、USDC）、最低歸集金額、暫停旗標 |
| Vault | `["vault", account(20 bytes)]` | 每位使用者一個，作為其 USDT、USDC token account 的擁有者 |

Vault 位址由 CAFECA `account` 決定性衍生，任何人都能重算並驗證，沒有每人私鑰。

### 指令

| 指令 | 權限 | 行為 |
| --- | --- | --- |
| `initialize` / `update_config` | 管理者多簽 | 設定金庫、mint、門檻；變更金庫建議加時間鎖 |
| `open_vault(account)` | 任何人（由 AIHub 付租金） | 建立 Vault 與兩個 token account |
| `sweep(account, mint)` | 任何人 | 餘額達門檻時，把 Vault 該幣別全額轉入 Config 指定的金庫，並發出 `Deposited { account, mint, amount }` 事件 |
| `close_vault(account)` | 管理者 | 餘額為零時關閉帳戶、回收租金 |

`sweep` 的目的地寫死為金庫，所以不需要權限控管：chain-worker 的操作金鑰只用來付交易費，外洩也無法盜走資金。

### 入帳流程

1. 使用者開啟儲值頁 → 後端呼叫 `open_vault`（若尚未建立）→ 顯示入金位址。
2. 使用者轉入 USDT 或 USDC。chain-worker 偵測到餘額後顯示「待入帳」。
3. 餘額 ≥ 100 USD 時 chain-worker 送出 `sweep`；交易 `finalized` 後依 `Deposited` 事件入帳，以（交易簽章, 事件序號）為唯一鍵防止重複。
4. 低於 100 USD 的入金留在 Vault，累積達門檻才歸集入帳，不需要退款流程。

以歸集事件而非原始轉帳作為入帳依據，好處是事件格式由自家程式定義，不必解析各種錢包與交易所的轉帳形式，且最低儲值門檻由鏈上程式強制。

### 需在 devnet／主網驗證的事項

- PDA 是 off-curve 位址，部分錢包或交易所可能拒絕以它作為收款人。備案是在儲值頁直接顯示各幣別的 token account 位址（USDT、USDC 各一）。需以主流錢包與交易所實測後決定顯示方式。
- 官方 mint 位址由發行方文件核對後寫入 Config，其他代幣一律忽略。
- 程式上主網前需外部審計；升級權限交給多簽，穩定後考慮凍結。

### 多簽與金庫（建議）

| 角色 | 建議 | 說明 |
| --- | --- | --- |
| 金庫 | Squads 多簽，起步 2-of-3 | 三位簽署人各持一支硬體錢包，分屬不同人；團隊擴大後升為 3-of-5 |
| 程式升級權限 | 同一個多簽，加 48 小時時間鎖 | 審計並穩定運行後考慮凍結升級 |
| Config 管理者 | 同一個多簽 | 變更金庫位址同樣受時間鎖限制，給監控留反應時間 |
| 操作金鑰 | chain-worker 持有的熱金鑰 | 只付交易費與租金，餘額維持少量 SOL，無資金控制權 |

金庫的穩定幣需定期換成法幣支付上游帳單，出金流程（由誰發起、經哪個交易所、帳務如何認列）需與財務另訂。

**待決**：三位簽署人名單。

## 8. 資料模型（初稿）

`users`（主鍵為 CAFECA `account`）、`sessions`、`api_keys`、`vaults`、`deposits`、`ledger_entries`、`requests`（每次呼叫的模型、token 數、成本、延遲）、`models`、`model_prices`、`provider_keys`。

## 9. 安全與法遵

- 上游金鑰以主金鑰加密保存；chain-worker 的操作金鑰只有付費用途，資金控制權在多簽。
- 濫用防護：每 Key／每帳號速率限制、單次請求成本上限、異常用量告警。
- 預設不保存請求與回應內容，只存計量中繼資料。
- 法遵：收取穩定幣作為服務對價，可能涉及台灣虛擬資產服務相關規範、洗錢防制與稅務認列，需由法務／會計確認（本文件不構成法律意見）。目前決定不要求實名，法務若認定需要客戶審查，可改為儲值時要求 CAFECA 鏈上實名等級，登入流程不必重做。

## 10. 里程碑

| 階段 | 內容 |
| --- | --- |
| M0 | Monorepo 骨架、CI（建置映像並推送到 registry）、Docker Compose、DB schema、在 Caloud 部署出一個空殼服務 |
| M1 | Sign in with CAFECA（Boltchain 測試網）、API Key 管理 |
| M2 | 閘道：一家上游的 chat completions + 串流、計量與扣款（先以手動加值測試） |
| M3 | `aihub-deposit` 程式與 chain-worker，在 Solana devnet 跑通配址、入金、歸集、入帳 |
| M4 | 主控台：餘額、儲值頁、用量報表；補齊另外兩家上游 |
| M5 | 程式審計、主網部署、監控、對帳報表、壓測 |

## 11. 未來可評估

CAFECA 已有支出通道（ChannelValidator）與 x402 商家購買流程。日後可評估讓使用者或 AI 代理直接以 CAFECA 支出通道支付 AIHub 用量，作為 Solana 儲值以外的第二條付款路徑。

## 12. 部署（Caloud）

Caloud 以上傳 docker compose 檔的方式部署，流量經它的反向代理轉發到 `service:port`。它的 compose 安全政策對 AIHub 的影響：

| Caloud 規則 | AIHub 的對應做法 |
| --- | --- |
| 禁止 `build`，每個 service 必須有 `image` | CI 建置 `web`、`gateway`、`chain-worker` 映像並推送到 registry，compose 只引用映像標籤 |
| 禁止 `ports` | 不對主機開 port；`web` 與 `gateway` 各綁一個網域（例如主控台與 `api.` 子網域） |
| 禁止 `env_file` 與主機路徑掛載，只允許具名 volume | 設定全走 `environment`；Postgres 與 Redis 作為同一個 compose 內的 service，資料放具名 volume |
| 每個 service 記憶體上限 1 GB、程序數 512 | 服務保持精簡；Postgres 需調整設定以符合上限 |

已確認：

- 私有映像：Caloud 可拉取私有 registry 的映像。
- 機密：上游金鑰的主金鑰、資料庫密碼、Solana 操作金鑰在 Caloud 管理介面設定為加密環境變數，不寫入 compose 檔與 repo。
- 備份：AIHub 自行排程備份。compose 內加一個備份 service，定期 `pg_dump`、加密後上傳到主機以外的物件儲存；每日一次、保留 30 天為起點，並定期演練還原。帳本可與鏈上 `Deposited` 事件對帳，入金紀錄即使遺失也能重建，但用量扣款紀錄只存在資料庫。

待實測（M0）：

- 串流：`gateway` 的 SSE 長連線經反向代理時不被緩衝、不被逾時切斷。M0 的空殼服務會附一個串流測試端點來驗證；若不通過，需請 Caloud 調整代理設定後才能進 M2。

待評估：

- 可用性：目前為單一主機，閘道停機即全站停機，上線前需評估可接受的停機時間。

## 13. 待決事項總表

- 多簽三位簽署人名單，以及金庫出金流程
- Caloud 串流實測（M0）、備份的異地儲存位置、可接受的停機時間
- 三家上游的轉售條款
- CAFECA 主網時程
- 入金位址顯示方式（待 devnet／主網實測）
