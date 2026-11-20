# AIHub 規劃草案 v0.2

> 狀態：討論中（2026-11-20）。標示「待決」的項目尚未定案。
> v0.2 變更：登入改為 Sign in with CAFECA（參考 `CAFECA-IO/cafeca`）、入金改為自寫 Solana 程式（PDA）、收費與儲值政策定案。

## 1. 產品定位

AIHub 是類似 OpenRouter 的 AI 聚合閘道：使用者以一把 AIHub API Key 呼叫多家 AI 模型，以 CAFECA 數位身分登入，並以 Solana 鏈上的 USDT / USDC 儲值使用額度，按實際用量扣款。

## 2. 已確認的決策

| 項目 | 決策 |
| --- | --- |
| 登入 | Sign in with CAFECA（EIP-712 `SignIn` + ERC-1271 驗證），帳號主鍵為身分合約地址 `account` |
| 儲值幣別／鏈 | USDT、USDC；Solana（第一版僅此一條） |
| 收款方式 | 每位使用者專屬入金位址，由自寫 Solana 程式的 PDA 衍生，無每人私鑰 |
| 收費模式 | 仿 OpenRouter：token 照上游原價，儲值時收手續費 |
| 儲值政策 | 穩定幣 1:1 美元入帳；不可退款、不可提領；最低儲值 100 USD |
| 上游 | 第一版接 OpenAI、Anthropic、Google |
| 技術棧 | TypeScript 全端（Next.js + Node 閘道 + PostgreSQL），加上 Rust／Anchor 的入金程式，單一 monorepo |
| Git | 位於 `github.com/CAFECA-IO/` |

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

**待決 A**：是否要求實名等級？選項：(1) 不要求；(2) 登入不要求，但儲值需 `kyc_level ≥ 2`，有助於洗錢防制；(3) 一律要求。

**待決 B**：是否允許 CAFECA 的 AI 子錢包登入？它是獨立地址、沒有實名等級；若採待決 A 的 (3) 就會自動排除。

**風險**：CAFECA 目前部署在 Boltchain 測試網（chainId 8018），AIHub 正式上線時程受 CAFECA 錢包正式網域與主網時程牽動。

## 5. API 閘道

- 端點：`POST /v1/chat/completions`（含 SSE 串流）、`GET /v1/models`。之後擴充 embeddings、圖像、Anthropic Messages 相容端點。
- 模型命名採 `provider/model`，與 OpenRouter 習慣一致，既有 SDK 改 base URL 即可使用。
- API Key：格式 `sk-aihub-…`，只在建立時顯示一次，資料庫只存雜湊；每把 Key 可設額度上限、速率限制、可停用。
- 上游金鑰以 KMS 加密保存；支援同模型多把上游金鑰的備援與重試。
- 用量以上游回傳的 usage 為準；串流中斷時以已送出的 token 估算結算。

**待確認**：三家上游的商業條款是否允許轉售 API 存取，需逐家確認（可能要另簽協議或走雲端經銷管道）。

## 6. 額度與計費

- 記帳單位為 micro-USD 整數（1 USD = 1,000,000）。Solana 上 USDT、USDC 皆為 6 位小數，鏈上最小單位 1:1 對應。
- Token 價格照上游原價，不加成。營收來自儲值手續費：入帳額度 = 入金金額 ×（1 − 費率），手續費另記一筆分錄。
- 帳本採只增不改的分錄（deposit / fee / reserve / settle / adjust），餘額由分錄彙總，可隨時與鏈上事件對帳。
- 請求流程：依 `max_tokens` 預扣上限 → 轉發 → 依實際用量結算、退回差額。餘額不足回 402。
- 額度不可退款、不可提領，需在服務條款與儲值頁明示。

**待決 C**：手續費率（草案暫定 5%，可由設定調整），以及 100 USD 門檻以內扣前的入金金額計算（建議）。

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

**待決 D**：管理者多簽與金庫的保管方式（例如 Squads 多簽、簽署人與門檻）。

## 8. 資料模型（初稿）

`users`（主鍵為 CAFECA `account`）、`sessions`、`api_keys`、`vaults`、`deposits`、`ledger_entries`、`requests`（每次呼叫的模型、token 數、成本、延遲）、`models`、`model_prices`、`provider_keys`。

## 9. 安全與法遵

- 上游金鑰經 KMS 加密；chain-worker 的操作金鑰只有付費用途，資金控制權在多簽。
- 濫用防護：每 Key／每帳號速率限制、單次請求成本上限、異常用量告警。
- 預設不保存請求與回應內容，只存計量中繼資料。
- 法遵：收取穩定幣作為服務對價，可能涉及台灣虛擬資產服務相關規範、洗錢防制與稅務認列，需由法務／會計確認（本文件不構成法律意見）。CAFECA 的鏈上實名等級可作為洗錢防制的依據之一。

## 10. 里程碑

| 階段 | 內容 |
| --- | --- |
| M0 | Monorepo 骨架、CI、Docker Compose（Postgres、Redis）、DB schema |
| M1 | Sign in with CAFECA（Boltchain 測試網）、API Key 管理 |
| M2 | 閘道：一家上游的 chat completions + 串流、計量與扣款（先以手動加值測試） |
| M3 | `aihub-deposit` 程式與 chain-worker，在 Solana devnet 跑通配址、入金、歸集、入帳 |
| M4 | 主控台：餘額、儲值頁、用量報表；補齊另外兩家上游 |
| M5 | 程式審計、主網部署、監控、對帳報表、壓測 |

## 11. 未來可評估

CAFECA 已有支出通道（ChannelValidator）與 x402 商家購買流程。日後可評估讓使用者或 AI 代理直接以 CAFECA 支出通道支付 AIHub 用量，作為 Solana 儲值以外的第二條付款路徑。

## 12. 待決事項總表

- A：是否要求實名等級（不要求／儲值時要求／一律要求）
- B：是否允許 AI 子錢包登入
- C：手續費率與門檻計算方式
- D：多簽與金庫保管方式
- E：Git repo 名稱（暫定 `CAFECA-IO/AIHub`）、公開或私有、授權條款
- F：部署環境
